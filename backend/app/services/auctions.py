"""Component 03 business rules: listing surplus meals, taking bids and finding the winner.

Every change to a listing first locks its row (SELECT ... FOR UPDATE on PostgreSQL), so two bids
at the same moment are checked one after the other. Times always come from this server's clock,
never from the browser.
"""

from __future__ import annotations

import secrets
from datetime import datetime, timedelta, timezone
from decimal import ROUND_FLOOR, ROUND_HALF_UP, Decimal
from types import SimpleNamespace

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from app.ml import price_model, waste_risk_model
from app.models.auction import SOURCE_AT_RISK, SurplusBid, SurplusListing
from app.models.inventory import Dish, InventoryBatch, RecipeIngredient, Restaurant
from app.models.user import User, UserProfile
from app.services import inventory

START_SHARE = Decimal("0.20")  # lowest starting price: 20% of the normal price
MAXIMUM_SHARE = Decimal("0.70")  # a bid of 70% (30% off) wins at once
MAX_AHEAD = timedelta(hours=24)
MIN_DURATION = timedelta(minutes=1)
MAX_DURATION = timedelta(hours=6)
MAX_COLLECTION = timedelta(hours=6)
CLOCK_SLACK = timedelta(minutes=2)  # an opening time this little in the past counts as "now"

HISTORY_MIN_DURATION = timedelta(minutes=5)  # shorter auctions are only tests, so the price model ignores them

MARKET_KEEPS_ENDED = timedelta(hours=12)
MARKET_KEEPS_WINS = timedelta(hours=48)
REPORT_DAYS = 30

AT_RISK_DAYS = 3
MAX_SUGGESTED_PORTIONS = 4  # one winner takes the whole pack, so a pack stays small
MAX_SUGGESTIONS = 6

SRI_LANKA = timezone(timedelta(hours=5, minutes=30))
CODE_LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"  # without 0/O, 1/I/L
ZERO = Decimal("0")


def _aware(moment: datetime) -> datetime:
    """SQLite (used by the tests) gives times back without a time zone. They are always UTC."""
    return moment if moment.tzinfo else moment.replace(tzinfo=timezone.utc)


def _rupees(value: Decimal) -> int:
    return int(Decimal(value).quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def _money(value: int | Decimal) -> str:
    return f"Rs. {int(value):,}"


def _conflict(message: str) -> HTTPException:
    return HTTPException(status.HTTP_409_CONFLICT, message)


# ----------------------------------------------------------------- state
def top_bid(listing: SurplusListing) -> SurplusBid | None:
    return max(listing.bids, key=lambda bid: Decimal(bid.amount), default=None)


def state_of(listing: SurplusListing, now: datetime) -> str:
    if listing.cancelled_at:
        return "cancelled"
    if listing.collected_at:
        return "collected"
    if listing.won_at:
        return "won"
    if now < _aware(listing.opens_at):
        return "upcoming"
    if now < _aware(listing.closes_at):
        return "live"
    return "won" if listing.bids else "unsold"


def _lock_listing(db: Session, restaurant: Restaurant, listing_id: int) -> SurplusListing:
    listing = db.scalars(
        select(SurplusListing)
        .where(SurplusListing.id == listing_id, SurplusListing.restaurant_id == restaurant.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    ).first()
    if listing is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "This listing was not found.")
    # Read the bids after the lock is held, so a bid that was just saved is always seen.
    db.refresh(listing, attribute_names=["bids"])
    return listing


# ----------------------------------------------------------------- bidding
def place_bid(db: Session, restaurant: Restaurant, listing_id: int, user: User, amount: int, clock) -> SurplusListing:
    """Checks and saves one bid. clock is read only after the lock, so waiting never lets a late bid in."""
    listing = _lock_listing(db, restaurant, listing_id)
    now = clock()
    state = state_of(listing, now)
    if state == "upcoming":
        raise _conflict("Bidding has not opened yet.")
    if state == "cancelled":
        raise _conflict("The restaurant cancelled this listing.")
    if state != "live":
        raise _conflict("Bidding has ended for this meal.")

    maximum = _rupees(listing.maximum_price)
    if amount > maximum:
        raise _conflict(f"The highest bid allowed is {_money(maximum)}.")
    top = top_bid(listing)
    if top is None:
        if amount < _rupees(listing.starting_price):
            raise _conflict(f"The lowest bid is {_money(_rupees(listing.starting_price))}.")
    else:
        if amount <= _rupees(top.amount):
            raise _conflict(f"Someone has already bid {_money(_rupees(top.amount))}. Bid more than that.")
        if top.user_id == user.id and amount < maximum:
            raise _conflict("You already have the highest bid.")

    db.add(SurplusBid(listing_id=listing.id, user_id=user.id, amount=Decimal(amount), created_at=now))
    if amount == maximum:
        listing.won_at = now
    db.flush()
    db.refresh(listing, attribute_names=["bids"])
    return listing


# ----------------------------------------------------------------- creating and ending listings
def _check_times(opens: datetime, closes: datetime, collect_by: datetime, now: datetime) -> None:
    if opens < now - CLOCK_SLACK:
        raise HTTPException(422, "The opening time has already passed.")
    if opens > now + MAX_AHEAD:
        raise HTTPException(422, "Bidding must open within the next 24 hours.")
    if not MIN_DURATION <= closes - max(opens, now) <= MAX_DURATION:
        raise HTTPException(422, "Bidding must stay open for between 1 minute and 6 hours.")
    if not closes < collect_by <= closes + MAX_COLLECTION:
        raise HTTPException(422, "The collection time must be after bidding closes, and within 6 hours of it.")


def create_listing(db: Session, restaurant: Restaurant, payload, admin: User, now: datetime) -> SurplusListing:
    opens = payload.opens_at or now
    _check_times(opens, payload.closes_at, payload.collect_by, now)
    opens = max(opens, now)

    dish = None
    if payload.dish_id is not None:
        dish = db.scalars(
            select(Dish).where(Dish.id == payload.dish_id, Dish.restaurant_id == restaurant.id, Dish.is_active.is_(True))
        ).first()
        if dish is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Dish not found.")
    elif payload.source != SOURCE_AT_RISK and payload.item_name:
        dish = db.scalars(select(Dish).where(Dish.restaurant_id == restaurant.id, Dish.name == payload.item_name)).first()
    if payload.source == SOURCE_AT_RISK and dish is None:
        raise HTTPException(422, "Choose the dish to cook from the stock.")
    name = dish.name if dish else payload.item_name
    if not name:
        raise HTTPException(422, "Choose a dish.")

    reference = Decimal(payload.price_per_portion * payload.portions)
    maximum = _rupees(reference * MAXIMUM_SHARE)
    lowest = max(1, _rupees(reference * START_SHARE))
    starting = payload.starting_price or lowest
    if not lowest <= starting < maximum:
        raise HTTPException(422, f"The starting price must be from {_money(lowest)} to {_money(maximum - 1)}.")

    stock_used, cost = None, None
    if payload.source == SOURCE_AT_RISK:
        # Only batches still good on the collection day may be used, so expired food never goes on sale.
        stock_used, cost = _cook(db, restaurant, dish.id, payload.portions, payload.collect_by.astimezone(SRI_LANKA).date())

    listing = SurplusListing(
        restaurant_id=restaurant.id,
        dish_id=dish.id if dish else None,
        item_name=name,
        source=payload.source,
        portions=payload.portions,
        reference_price=reference,
        starting_price=Decimal(starting),
        maximum_price=Decimal(maximum),
        opens_at=opens.astimezone(timezone.utc),
        closes_at=payload.closes_at.astimezone(timezone.utc),
        collect_by=payload.collect_by.astimezone(timezone.utc),
        pickup_code="".join(secrets.choice(CODE_LETTERS) for _ in range(6)),
        stock_used=stock_used,
        ingredient_cost=cost,
        created_by=admin.id,
        created_at=now,
    )
    db.add(listing)
    db.flush()
    return listing


def _cook(db: Session, restaurant: Restaurant, dish_id: int, portions: int, usable_on) -> tuple[list[dict], Decimal]:
    """Takes the recipe from stock with Component 02's own rules and notes which batches it came from."""
    ingredient_ids = sorted(db.scalars(select(RecipeIngredient.ingredient_id).where(RecipeIngredient.dish_id == dish_id)))
    before = {
        batch.id: Decimal(batch.quantity_remaining)
        for ingredient_id in ingredient_ids
        for batch in inventory._lock_batches(db, ingredient_id, usable_on, include_expired=False)
    }
    inventory.cook_dish(db, restaurant, dish_id, SimpleNamespace(portions=portions, quantities=None), usable_on)
    used, cost = [], ZERO
    for batch in db.scalars(select(InventoryBatch).where(InventoryBatch.id.in_(before)).order_by(InventoryBatch.id)):
        taken = before[batch.id] - Decimal(batch.quantity_remaining)
        if taken > 0:
            used.append({"batch_id": batch.id, "quantity": str(taken)})
            cost += taken * Decimal(batch.purchase_cost_per_unit)
    return used, cost.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def cancel_listing(db: Session, restaurant: Restaurant, listing_id: int, reason: str, return_stock: bool, clock) -> SurplusListing:
    listing = _lock_listing(db, restaurant, listing_id)
    now = clock()
    state = state_of(listing, now)
    if state in ("cancelled", "collected", "unsold"):
        raise _conflict("This listing has already ended.")
    if return_stock:
        if not listing.stock_used:
            raise _conflict("No stock was taken for this listing.")
        for line in sorted(listing.stock_used, key=lambda entry: entry["batch_id"]):
            batch = db.scalars(
                select(InventoryBatch)
                .where(InventoryBatch.id == line["batch_id"])
                .with_for_update()
                .execution_options(populate_existing=True)
            ).one()
            restored = Decimal(batch.quantity_remaining) + Decimal(line["quantity"])
            batch.quantity_remaining = min(restored, Decimal(batch.quantity_received))
        listing.stock_used = None
        listing.ingredient_cost = None
    listing.cancelled_at = now
    listing.cancel_reason = reason
    db.flush()
    return listing


def mark_collected(db: Session, restaurant: Restaurant, listing_id: int, clock) -> SurplusListing:
    listing = _lock_listing(db, restaurant, listing_id)
    now = clock()
    if state_of(listing, now) != "won":
        raise _conflict("Only a meal that was won and not yet collected can be marked as collected.")
    listing.collected_at = now
    db.flush()
    return listing


# ----------------------------------------------------------------- AI starting price
def _price_history(db: Session, restaurant: Restaurant, now: datetime) -> tuple[int, dict | None]:
    """What happened in the latest finished auctions. Cancelled ones say nothing about the customers."""
    listings = db.scalars(
        select(SurplusListing)
        .where(
            SurplusListing.restaurant_id == restaurant.id,
            SurplusListing.cancelled_at.is_(None),
            (SurplusListing.closes_at <= now) | SurplusListing.won_at.is_not(None),
        )
        .options(selectinload(SurplusListing.bids))
        .order_by(SurplusListing.closes_at.desc(), SurplusListing.id.desc())
        .limit(100)
    )
    rows = [row for row in listings if row.closes_at - row.opens_at >= HISTORY_MIN_DURATION][: price_model.HISTORY_LISTINGS]
    if len(rows) < price_model.MIN_HISTORY:
        return len(rows), None
    won = [float(top_bid(row).amount / row.reference_price) for row in rows if row.bids]
    return len(rows), {
        "recent_bidders": sum(len({bid.user_id for bid in row.bids}) for row in rows) / len(rows),
        "recent_start_share": sum(float(row.starting_price / row.reference_price) for row in rows) / len(rows),
        "recent_winning_share": sum(won) / len(won) if won else None,
    }


def advise_price(db: Session, restaurant: Restaurant, payload, now: datetime) -> dict:
    """The AI's starting price for a listing that is not saved yet. The admin decides whether to use it."""
    opens = payload.opens_at or now
    _check_times(opens, payload.closes_at, payload.collect_by, now)
    opens = max(opens, now)
    count, history = _price_history(db, restaurant, now)
    features = price_model.listing_features(
        name=payload.item_name,
        portions=payload.portions,
        price_per_portion=payload.price_per_portion,
        opens=opens.astimezone(SRI_LANKA),
        closes=payload.closes_at.astimezone(SRI_LANKA),
        collect_by=payload.collect_by.astimezone(SRI_LANKA),
        history=history,
    )
    try:
        advice = price_model.recommend(features)
    except FileNotFoundError as error:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, str(error)) from error

    reference = Decimal(payload.price_per_portion * payload.portions)
    maximum = _rupees(reference * MAXIMUM_SHARE)
    lowest = max(1, _rupees(reference * START_SHARE))
    step = 10 if reference >= 500 else 1
    options = []
    for index, option in enumerate(advice["options"]):
        price = lowest if index == 0 else _rupees(reference * Decimal(str(option["share"])) / step) * step
        price = min(max(price, lowest), maximum - 1)
        winning = min(max(_rupees(reference * Decimal(str(option["winning_share"]))), price), maximum)
        options.append(
            {
                "share": option["share"],
                "price": price,
                "sale_chance": round(option["sale_chance"], 4),
                "expected_winning_bid": winning,
                "expected_recovery": _rupees(Decimal(str(option["sale_chance"])) * winning),
            }
        )
    return {
        "recommended": options[advice["best"]],
        "usual": options[0],
        "options": options,
        "finished_auctions_used": count if history else 0,
        "outside_training": advice["outside_training"],
        "data_note": price_model.DATA_NOTE,
    }


# ----------------------------------------------------------------- views
def _base_view(listing: SurplusListing, now: datetime) -> dict:
    top = top_bid(listing)
    return {
        "id": listing.id,
        "item_name": listing.item_name,
        "source": listing.source,
        "portions": listing.portions,
        "reference_price": _rupees(listing.reference_price),
        "starting_price": _rupees(listing.starting_price),
        "maximum_price": _rupees(listing.maximum_price),
        "opens_at": _aware(listing.opens_at),
        "closes_at": _aware(listing.closes_at),
        "collect_by": _aware(listing.collect_by),
        "state": state_of(listing, now),
        "highest_bid": _rupees(top.amount) if top else None,
        "bid_count": len(listing.bids),
    }


def customer_view(listing: SurplusListing, user: User, now: datetime) -> dict:
    view = _base_view(listing, now)
    numbers: dict[int, int] = {}
    for bid in listing.bids:  # oldest first, so a customer keeps one number per listing
        numbers.setdefault(bid.user_id, len(numbers) + 1)
    top = top_bid(listing)
    finished = view["state"] in ("won", "collected")
    won_by_me = bool(finished and top and top.user_id == user.id)

    def label(bid: SurplusBid) -> str:
        return "You" if bid.user_id == user.id else f"Customer #{numbers[bid.user_id]:02d}"

    return {
        **view,
        "bids": [
            {"id": bid.id, "bidder": label(bid), "amount": _rupees(bid.amount), "placed_at": _aware(bid.created_at), "mine": bid.user_id == user.id}
            for bid in reversed(listing.bids)
        ],
        "leading": bool(view["state"] == "live" and top and top.user_id == user.id),
        "won_by_me": won_by_me,
        "winner": label(top) if finished and top else None,
        "ended_early": listing.won_at is not None,
        "cancel_reason": listing.cancel_reason,
        "pickup_code": listing.pickup_code if won_by_me else None,
    }


def public_market(db: Session, restaurant: Restaurant, now: datetime) -> dict:
    """For guests: open and coming listings, without any bidder details."""
    listings = db.scalars(
        select(SurplusListing)
        .where(SurplusListing.restaurant_id == restaurant.id, SurplusListing.closes_at > now, SurplusListing.cancelled_at.is_(None))
        .options(selectinload(SurplusListing.bids))
        .order_by(SurplusListing.closes_at, SurplusListing.id)
    )
    views = [_base_view(listing, now) for listing in listings]
    return {"server_time": now, "listings": [view for view in views if view["state"] in ("live", "upcoming")]}


def customer_market(db: Session, restaurant: Restaurant, user: User, now: datetime) -> dict:
    listings = db.scalars(
        select(SurplusListing)
        .where(SurplusListing.restaurant_id == restaurant.id, SurplusListing.closes_at > now - MARKET_KEEPS_WINS)
        .options(selectinload(SurplusListing.bids))
        .order_by(SurplusListing.closes_at, SurplusListing.id)
        .execution_options(populate_existing=True)
    )
    shown = []
    for listing in listings:
        view = customer_view(listing, user, now)
        took_part = any(bid["mine"] for bid in view["bids"])
        recent = _aware(listing.closes_at) > now - MARKET_KEEPS_ENDED
        if view["state"] == "cancelled":
            keep = took_part and recent
        else:
            keep = recent or view["won_by_me"]
        if keep:
            shown.append(view)
    return {"server_time": now, "restaurant": restaurant.name, "listings": shown}


def admin_view(listing: SurplusListing, phones: dict[int, str], now: datetime) -> dict:
    view = _base_view(listing, now)
    top = top_bid(listing)
    winner = None
    if top and view["state"] in ("won", "collected"):
        winner = {"name": top.user.full_name, "email": top.user.email, "phone": phones.get(top.user_id), "amount": _rupees(top.amount)}
    return {
        **view,
        "dish_id": listing.dish_id,
        "bids": [
            {"id": bid.id, "customer": bid.user.full_name, "amount": _rupees(bid.amount), "placed_at": _aware(bid.created_at)}
            for bid in reversed(listing.bids)
        ],
        "winner": winner,
        "pickup_code": listing.pickup_code,
        "ingredient_cost": float(listing.ingredient_cost) if listing.ingredient_cost is not None else None,
        "can_return_stock": bool(listing.stock_used),
        "cancel_reason": listing.cancel_reason,
        "collected_at": _aware(listing.collected_at) if listing.collected_at else None,
    }


def admin_market(db: Session, restaurant: Restaurant, now: datetime) -> dict:
    listings = list(
        db.scalars(
            select(SurplusListing)
            .where(SurplusListing.restaurant_id == restaurant.id, SurplusListing.closes_at > now - timedelta(days=REPORT_DAYS))
            .options(selectinload(SurplusListing.bids).selectinload(SurplusBid.user))
            .order_by(SurplusListing.closes_at.desc(), SurplusListing.id.desc())
            .execution_options(populate_existing=True)
        )
    )
    bidders = {bid.user_id for listing in listings for bid in listing.bids}
    phones = dict(db.execute(select(UserProfile.user_id, UserProfile.phone_number).where(UserProfile.user_id.in_(bidders))).all()) if bidders else {}
    views = [admin_view(listing, phones, now) for listing in listings]
    collected = [view for view in views if view["state"] == "collected"]
    waiting = [view for view in views if view["state"] == "won"]
    return {
        "server_time": now,
        "summary": {
            "days": REPORT_DAYS,
            # Money counts only once the customer has collected and paid.
            "recovered": sum(view["highest_bid"] for view in collected),
            "awaiting": sum(view["highest_bid"] for view in waiting),
            "portions_collected": sum(view["portions"] for view in collected),
            "won_count": len(collected) + len(waiting),
            "finished_count": sum(1 for view in views if view["state"] in ("won", "collected", "unsold")),
        },
        "listings": views,
    }


# ----------------------------------------------------------------- what to cook from stock at risk
def _waste_chances(items: list[dict], today) -> dict[int, dict]:
    """Component 02's AI result per batch. Without the model file the expiry rule below still works."""
    try:
        return {row["batch_id"]: row for row in waste_risk_model.assess(items, today)["batches"]}
    except FileNotFoundError:
        return {}


def suggest_dishes(db: Session, restaurant: Restaurant, now: datetime) -> list[dict]:
    """Dishes that would use up stock that is likely to be wasted, most valuable rescue first.

    A batch counts as at risk when part of it is expected to be left at expiry and it either
    expires within 3 days or gets an alert from the waste risk model. Expired batches never count,
    and neither do batches without an expiry date: nobody knows how fresh they are.
    """
    today = now.astimezone(SRI_LANKA).date()
    items = inventory.build_overview(db, restaurant, today)["items"]
    chances = _waste_chances(items, today)

    usable: dict[int, Decimal] = {}
    risky: dict[int, dict] = {}
    for item in items:
        live = [batch for batch in item["batches"] if not batch["expired"]]
        usable[item["id"]] = sum((Decimal(str(batch["quantity_remaining"])) for batch in live), ZERO)
        flagged = [
            batch
            for batch in live
            if batch["expiry_date"] is not None
            and batch["unused_at_expiry"] > 0
            and (batch["days_to_expiry"] <= AT_RISK_DAYS or chances.get(batch["id"], {}).get("alert"))
        ]
        if flagged:
            known = [chances[batch["id"]]["probability"] for batch in flagged if chances.get(batch["id"], {}).get("probability") is not None]
            quantity = sum((Decimal(str(batch["unused_at_expiry"])) for batch in flagged), ZERO)
            value = sum((Decimal(str(batch["unused_at_expiry"])) * Decimal(str(batch["purchase_cost_per_unit"])) for batch in flagged), ZERO)
            risky[item["id"]] = {
                "item": item,
                "quantity": quantity,
                "unit_cost": value / quantity,
                "days": min(batch["days_to_expiry"] for batch in flagged),
                "chance": max(known) if known else None,
            }
    if not risky:
        return []

    dishes = db.scalars(
        select(Dish)
        .where(Dish.restaurant_id == restaurant.id, Dish.is_active.is_(True))
        .options(selectinload(Dish.recipe).selectinload(RecipeIngredient.ingredient))
        .order_by(Dish.id)
    )
    suggestions = []
    for dish in dishes:
        if not dish.recipe or any(line.ingredient_id not in usable for line in dish.recipe):
            continue
        needs = {
            line.ingredient_id: inventory.convert_quantity(Decimal(line.quantity_per_portion), line.unit, line.ingredient.standard_unit)
            for line in dish.recipe
        }
        possible = min(int((usable[key] / need).to_integral_value(rounding=ROUND_FLOOR)) for key, need in needs.items())
        rescued = [key for key in needs if key in risky]
        if possible < 1 or not rescued:
            continue
        wanted = max(int((risky[key]["quantity"] / needs[key]).to_integral_value(rounding=ROUND_FLOOR)) for key in rescued)
        portions = max(1, min(possible, wanted, MAX_SUGGESTED_PORTIONS))
        value = sum((min(risky[key]["quantity"], needs[key] * portions) * risky[key]["unit_cost"] for key in rescued), ZERO)
        rescued.sort(key=lambda key: (risky[key]["days"], -needs[key] * risky[key]["unit_cost"]))
        suggestions.append(
            {
                "dish_id": dish.id,
                "dish_name": dish.name,
                "suggested_portions": portions,
                "max_portions": min(possible, 100),
                "rescued_value": inventory.as_float(value),
                "at_risk": [
                    {
                        "ingredient_name": risky[key]["item"]["name"],
                        "unit": risky[key]["item"]["unit"],
                        "at_risk_quantity": inventory.as_float(risky[key]["quantity"]),
                        "days_to_expiry": risky[key]["days"],
                        "waste_chance": risky[key]["chance"],
                    }
                    for key in rescued
                ],
            }
        )
    suggestions.sort(key=lambda entry: (-entry["rescued_value"], entry["dish_id"]))
    return suggestions[:MAX_SUGGESTIONS]
