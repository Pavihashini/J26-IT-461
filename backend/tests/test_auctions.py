import importlib.util
import unittest
import warnings
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path
from unittest.mock import patch

from alembic.migration import MigrationContext
from alembic.operations import Operations
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, inspect
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool
from starlette.websockets import WebSocketDisconnect

from app.core.security import create_access_token, hash_password
from app.db.base import Base
from app.db.session import get_db
from app.main import app
from app.ml import price_model
from app.models.auction import SurplusBid, SurplusListing
from app.models.inventory import Dish, Ingredient, InventoryBatch, RecipeIngredient, Restaurant
from app.models.user import ROLE_ADMIN, ROLE_USER, User, UserProfile

START = datetime(2026, 6, 10, 15, 0, tzinfo=timezone.utc)  # 8:30 PM in Sri Lanka
TODAY = date(2026, 6, 10)
PASSWORD_HASH = hash_password("some-pass-1")
BACKEND = Path(__file__).resolve().parents[1]

warnings.filterwarnings("ignore", message="Dialect sqlite.*does \\*not\\* support Decimal")


def memory_engine():
    return create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)


class AuctionApiTest(unittest.TestCase):
    """Runs against an in-memory SQLite database, never the real Neon database."""

    def setUp(self) -> None:
        self.engine = memory_engine()
        Base.metadata.create_all(self.engine)
        self.session_factory = sessionmaker(bind=self.engine, expire_on_commit=False)

        def override_db():
            with self.session_factory() as db:
                yield db

        app.dependency_overrides[get_db] = override_db
        self.now = START
        clock = patch("app.api.routes.auctions._now", side_effect=lambda: self.now)
        clock.start()
        self.addCleanup(clock.stop)
        self.client = TestClient(app)

        with self.session_factory() as db:
            db.add(Restaurant(name="Green Room Bistro", currency_code="LKR"))
            people = {
                "admin": User(full_name="Admin", email="admin@example.com", password_hash=PASSWORD_HASH, role=ROLE_ADMIN),
                "nimal": User(full_name="Nimal Perera", email="nimal@example.com", password_hash=PASSWORD_HASH, role=ROLE_USER),
                "saman": User(full_name="Saman Silva", email="saman@example.com", password_hash=PASSWORD_HASH, role=ROLE_USER),
            }
            db.add_all(people.values())
            db.flush()
            db.add(UserProfile(user_id=people["nimal"].id, title="Mr", first_name="Nimal", last_name="Perera", country="Sri Lanka", country_code="+94", phone_number="+94771234567"))
            db.commit()
            self.headers = {
                name: {"Authorization": f"Bearer {create_access_token(user.id, user.role, user.password_hash)}"} for name, user in people.items()
            }

    def tearDown(self) -> None:
        app.dependency_overrides.clear()
        self.engine.dispose()

    # helpers
    def call(self, who: str | None, method: str, path: str = "", **kwargs):
        return self.client.request(method, f"/api/auctions{path}", headers=self.headers[who] if who else {}, **kwargs)

    def payload(self, **changes) -> dict:
        times = {"closes_at": self.now + timedelta(minutes=15), "collect_by": self.now + timedelta(minutes=75)}
        body = {"source": "leftover", "item_name": "Chicken biryani", "portions": 1, "price_per_portion": 1000, "safety_confirmed": True, **times, **changes}
        return {key: value.isoformat() if isinstance(value, datetime) else value for key, value in body.items()}

    def create(self, **changes) -> int:
        response = self.call("admin", "POST", "/manage", json=self.payload(**changes))
        self.assertEqual(response.status_code, 201, response.text)
        return response.json()["id"]

    def bid(self, who: str, listing_id: int, amount: int):
        return self.call(who, "POST", f"/{listing_id}/bids", json={"amount": amount})

    def seen_by(self, who: str, listing_id: int) -> dict | None:
        return next((row for row in self.call(who, "GET").json()["listings"] if row["id"] == listing_id), None)

    def managed(self, listing_id: int) -> dict:
        return next(row for row in self.call("admin", "GET", "/manage").json()["listings"] if row["id"] == listing_id)

    def stock(self, *, expiry_days: int = 1, quantity: int = 10, weekly: int = 7) -> tuple[int, int]:
        """One dish that needs 0.5 kg of chicken per portion. Returns the dish id and the batch id."""
        with self.session_factory() as db:
            restaurant = db.query(Restaurant).one()
            chicken = Ingredient(restaurant_id=restaurant.id, name="Chicken", standard_unit="kg", expected_weekly_usage=Decimal(weekly))
            dish = Dish(restaurant_id=restaurant.id, name="Chicken kottu")
            db.add_all([chicken, dish])
            db.flush()
            db.add(RecipeIngredient(dish_id=dish.id, ingredient_id=chicken.id, quantity_per_portion=Decimal("500"), unit="g"))
            batch = InventoryBatch(
                restaurant_id=restaurant.id, ingredient_id=chicken.id, quantity_received=Decimal(quantity), quantity_remaining=Decimal(quantity),
                unit="kg", purchase_cost_per_unit=Decimal("1200"), received_date=TODAY - timedelta(days=5), expiry_date=TODAY + timedelta(days=expiry_days),
            )
            db.add(batch)
            db.commit()
            return dish.id, batch.id

    def remaining(self, batch_id: int) -> float:
        with self.session_factory() as db:
            return float(db.get(InventoryBatch, batch_id).quantity_remaining)

    # access
    def test_who_may_do_what(self) -> None:
        listing_id = self.create()
        self.assertEqual(self.call(None, "GET").status_code, 401)
        self.assertEqual(self.call(None, "POST", f"/{listing_id}/bids", json={"amount": 300}).status_code, 401)
        self.assertEqual(self.bid("admin", listing_id, 300).status_code, 403)
        for method, path in (("GET", "/manage"), ("GET", "/manage/suggestions"), ("POST", "/manage"), ("POST", f"/manage/{listing_id}/cancel"), ("POST", f"/manage/{listing_id}/collected")):
            self.assertEqual(self.call("nimal", method, path, json={}).status_code, 403, path)
        self.assertEqual(self.bid("nimal", 999, 300).status_code, 404)

    def test_guests_see_listings_without_bidders(self) -> None:
        listing_id = self.create()
        self.bid("nimal", listing_id, 300)
        rows = self.call(None, "GET", "/public").json()["listings"]
        self.assertEqual((rows[0]["highest_bid"], rows[0]["bid_count"]), (300, 1))
        self.assertFalse({"bids", "pickup_code", "winner"} & set(rows[0]))
        self.now += timedelta(minutes=15)
        self.assertEqual(self.call(None, "GET", "/public").json()["listings"], [])

    # bidding
    def test_price_limits_are_for_the_whole_pack(self) -> None:
        row = self.managed(self.create(portions=4, price_per_portion=1100))
        self.assertEqual((row["reference_price"], row["starting_price"], row["maximum_price"]), (4400, 880, 3080))

    def test_bids_must_rise_and_are_saved(self) -> None:
        listing_id = self.create()
        self.assertEqual(self.bid("nimal", listing_id, 199).status_code, 409)
        self.assertEqual(self.bid("nimal", listing_id, 200).status_code, 201)
        self.assertIn("already have the highest", self.bid("nimal", listing_id, 300).json()["detail"])
        self.assertEqual(self.bid("saman", listing_id, 200).status_code, 409)
        self.assertEqual(self.bid("saman", listing_id, 201).status_code, 201)
        self.assertEqual(self.bid("nimal", listing_id, 701).status_code, 409)
        self.assertEqual(self.bid("nimal", listing_id, 0).status_code, 422)
        self.assertEqual(self.call("nimal", "POST", f"/{listing_id}/bids", json={"amount": 300.5}).status_code, 422)
        with self.session_factory() as db:
            self.assertEqual([int(bid.amount) for bid in db.query(SurplusBid).order_by(SurplusBid.id)], [200, 201])

    def test_other_bidders_are_anonymous(self) -> None:
        listing_id = self.create()
        self.bid("nimal", listing_id, 250)
        self.bid("saman", listing_id, 300)
        text = self.call("saman", "GET").text
        for secret in ("Nimal", "nimal@", "+9477"):
            self.assertNotIn(secret, text)
        row = self.seen_by("saman", listing_id)
        self.assertEqual([bid["bidder"] for bid in row["bids"]], ["You", "Customer #01"])
        self.assertTrue(row["leading"])
        self.assertIsNone(row["pickup_code"])
        self.assertFalse(self.seen_by("nimal", listing_id)["leading"])

    def test_highest_bid_wins_when_time_runs_out(self) -> None:
        listing_id = self.create()
        self.bid("nimal", listing_id, 250)
        self.bid("saman", listing_id, 300)
        self.bid("nimal", listing_id, 450)
        self.now += timedelta(minutes=15) - timedelta(seconds=1)
        self.assertEqual(self.seen_by("nimal", listing_id)["state"], "live")
        self.now += timedelta(seconds=1)  # exactly the closing time: too late
        self.assertIn("ended", self.bid("saman", listing_id, 500).json()["detail"])

        mine, other = self.seen_by("nimal", listing_id), self.seen_by("saman", listing_id)
        self.assertEqual((mine["state"], mine["won_by_me"], mine["winner"]), ("won", True, "You"))
        self.assertEqual((other["won_by_me"], other["winner"], other["pickup_code"]), (False, "Customer #01", None))
        row = self.managed(listing_id)
        self.assertEqual(row["winner"], {"name": "Nimal Perera", "email": "nimal@example.com", "phone": "+94771234567", "amount": 450})
        self.assertEqual(row["pickup_code"], mine["pickup_code"])

    def test_maximum_bid_wins_at_once(self) -> None:
        listing_id = self.create()
        self.bid("nimal", listing_id, 300)
        won = self.bid("nimal", listing_id, 700)  # the leader may still take it for the maximum
        self.assertEqual((won.status_code, won.json()["state"], won.json()["ended_early"]), (201, "won", True))
        self.assertEqual(self.bid("saman", listing_id, 700).status_code, 409)

    def test_no_bids_means_unsold(self) -> None:
        listing_id = self.create()
        self.now += timedelta(minutes=16)
        self.assertEqual(self.managed(listing_id)["state"], "unsold")
        self.assertIsNone(self.managed(listing_id)["winner"])

    def test_bidding_waits_for_the_opening_time(self) -> None:
        opens = START + timedelta(minutes=30)
        listing_id = self.create(opens_at=opens, closes_at=opens + timedelta(minutes=15), collect_by=opens + timedelta(hours=1))
        self.assertIn("not opened", self.bid("nimal", listing_id, 300).json()["detail"])
        self.now = opens
        self.assertEqual(self.bid("nimal", listing_id, 300).status_code, 201)

    # creating
    def test_bad_listings_are_refused(self) -> None:
        hours = lambda value: START + timedelta(hours=value)  # noqa: E731
        bad = [
            {"safety_confirmed": False},
            {"portions": 0},
            {"item_name": None},
            {"starting_price": 199},
            {"starting_price": 700},
            {"opens_at": hours(-1)},
            {"opens_at": hours(25), "closes_at": hours(26), "collect_by": hours(27)},
            {"closes_at": hours(-1)},
            {"closes_at": hours(7), "collect_by": hours(8)},
            {"collect_by": START},
            {"collect_by": hours(12)},
            {"source": "at_risk"},
            {"closes_at": "2026-06-10T21:15:00"},  # no time zone
        ]
        for changes in bad:
            response = self.call("admin", "POST", "/manage", json=self.payload(**changes))
            self.assertEqual(response.status_code, 422, f"{changes}: {response.text}")
        self.assertEqual(self.call("admin", "POST", "/manage", json=self.payload(dish_id=99)).status_code, 404)
        self.assertEqual(self.managed(self.create(starting_price=500))["starting_price"], 500)

    # stock at risk
    def test_cooking_from_stock_takes_the_ingredients(self) -> None:
        dish_id, batch_id = self.stock()
        listing_id = self.create(source="at_risk", dish_id=dish_id, portions=4)
        self.assertEqual(self.remaining(batch_id), 8)
        row = self.managed(listing_id)
        self.assertEqual((row["item_name"], row["ingredient_cost"], row["can_return_stock"]), ("Chicken kottu", 2400, True))

    def test_leftovers_do_not_touch_stock(self) -> None:
        dish_id, batch_id = self.stock()
        self.create(dish_id=dish_id, portions=4)
        self.assertEqual(self.remaining(batch_id), 10)

    def test_stock_that_expires_before_collection_is_never_used(self) -> None:
        dish_id, batch_id = self.stock(expiry_days=0)
        self.create(source="at_risk", dish_id=dish_id)  # collected today: still fine
        self.assertEqual(self.remaining(batch_id), 9.5)
        opens = START + timedelta(hours=23)
        late = self.payload(source="at_risk", dish_id=dish_id, opens_at=opens, closes_at=opens + timedelta(minutes=15), collect_by=opens + timedelta(hours=1))
        self.assertEqual(self.call("admin", "POST", "/manage", json=late).status_code, 409)
        self.assertEqual(self.remaining(batch_id), 9.5)

    def test_expired_stock_is_refused_and_not_suggested(self) -> None:
        dish_id, batch_id = self.stock(expiry_days=-1)
        self.assertEqual(self.call("admin", "GET", "/manage/suggestions").json(), [])
        self.assertEqual(self.call("admin", "POST", "/manage", json=self.payload(source="at_risk", dish_id=dish_id)).status_code, 409)
        self.assertEqual(self.remaining(batch_id), 10)

    def test_too_many_portions_change_nothing(self) -> None:
        dish_id, batch_id = self.stock()
        response = self.call("admin", "POST", "/manage", json=self.payload(source="at_risk", dish_id=dish_id, portions=21))
        self.assertEqual(response.status_code, 409)
        self.assertEqual(self.remaining(batch_id), 10)
        self.assertEqual(self.call("admin", "GET", "/manage").json()["listings"], [])

    def test_suggestions_rank_dishes_that_use_stock_at_risk(self) -> None:
        dish_id, _ = self.stock(expiry_days=2, quantity=5, weekly=7)  # 2 kg used in 2 days, 3 kg left over
        with patch("app.services.auctions.waste_risk_model.assess", side_effect=FileNotFoundError):
            row = self.call("admin", "GET", "/manage/suggestions").json()[0]
        self.assertEqual((row["dish_id"], row["suggested_portions"], row["max_portions"], row["rescued_value"]), (dish_id, 4, 10, 2400))
        self.assertEqual((row["at_risk"][0]["at_risk_quantity"], row["at_risk"][0]["days_to_expiry"], row["at_risk"][0]["waste_chance"]), (3, 2, None))
        with_model = self.call("admin", "GET", "/manage/suggestions").json()[0]
        self.assertTrue(0 <= with_model["at_risk"][0]["waste_chance"] <= 1)

    def test_undated_stock_is_never_suggested_as_at_risk(self) -> None:
        _, batch_id = self.stock(expiry_days=1, quantity=100, weekly=7)
        with self.session_factory() as db:
            db.get(InventoryBatch, batch_id).expiry_date = None
            db.commit()
        self.assertEqual(self.call("admin", "GET", "/manage/suggestions").json(), [])

    def test_safe_stock_is_not_suggested(self) -> None:
        self.stock(expiry_days=60, quantity=5, weekly=7)
        self.assertEqual(self.call("admin", "GET", "/manage/suggestions").json(), [])

    # cancelling and collecting
    def test_cancel_can_return_the_ingredients_once(self) -> None:
        dish_id, batch_id = self.stock()
        listing_id = self.create(source="at_risk", dish_id=dish_id, portions=4)
        body = {"reason": "Listed by mistake", "return_stock": True}
        self.assertEqual(self.call("admin", "POST", f"/manage/{listing_id}/cancel", json=body).status_code, 204)
        self.assertEqual(self.remaining(batch_id), 10)
        self.assertEqual(self.call("admin", "POST", f"/manage/{listing_id}/cancel", json=body).status_code, 409)
        self.assertEqual(self.remaining(batch_id), 10)
        self.assertEqual(self.bid("nimal", listing_id, 300).status_code, 409)

    def test_only_people_who_bid_see_a_cancelled_listing(self) -> None:
        listing_id = self.create()
        self.bid("nimal", listing_id, 300)
        self.assertEqual(self.call("admin", "POST", f"/manage/{listing_id}/cancel", json={"reason": "Not safe to eat", "return_stock": True}).status_code, 409)
        self.assertEqual(self.call("admin", "POST", f"/manage/{listing_id}/cancel", json={"reason": "Not safe to eat"}).status_code, 204)
        self.assertEqual(self.seen_by("nimal", listing_id)["cancel_reason"], "Not safe to eat")
        self.assertIsNone(self.seen_by("saman", listing_id))

    def test_money_counts_only_after_collection(self) -> None:
        sold, unsold = self.create(portions=2, price_per_portion=500), self.create()
        self.assertEqual(self.call("admin", "POST", f"/manage/{sold}/collected").status_code, 409)
        self.bid("nimal", sold, 400)
        self.now += timedelta(minutes=20)
        before = self.call("admin", "GET", "/manage").json()["summary"]
        self.assertEqual((before["recovered"], before["awaiting"], before["won_count"], before["finished_count"]), (0, 400, 1, 2))
        self.assertEqual(self.call("admin", "POST", f"/manage/{sold}/collected").status_code, 204)
        after = self.call("admin", "GET", "/manage").json()["summary"]
        self.assertEqual((after["recovered"], after["awaiting"], after["portions_collected"]), (400, 0, 2))
        self.assertEqual(self.call("admin", "POST", f"/manage/{sold}/collected").status_code, 409)
        self.assertEqual(self.call("admin", "POST", f"/manage/{unsold}/collected").status_code, 409)

    def test_old_listings_leave_the_customer_page_but_wins_stay_longer(self) -> None:
        won, unsold = self.create(), self.create()
        self.bid("nimal", won, 300)
        self.now += timedelta(hours=20)
        self.assertIsNotNone(self.seen_by("nimal", won))
        self.assertIsNone(self.seen_by("nimal", unsold))
        self.assertIsNone(self.seen_by("saman", won))

    # live updates
    # AI starting price
    def advice(self, who: str = "admin", **changes):
        body = self.payload(**changes)
        for key in ("source", "safety_confirmed"):
            body.pop(key)
        return self.call(who, "POST", "/manage/price-advice", json=body)

    def test_price_advice_follows_the_auction_rules_and_saves_nothing(self) -> None:
        self.assertEqual(self.advice("nimal").status_code, 403)
        for changes in ({}, {"portions": 4, "price_per_portion": 1100}, {"price_per_portion": 10}, {"portions": 100, "item_name": "Wattalapam"}):
            response = self.advice(**changes)
            self.assertEqual(response.status_code, 200, response.text)
            advice = response.json()
            normal = changes.get("price_per_portion", 1000) * changes.get("portions", 1)
            chances = [option["sale_chance"] for option in advice["options"]]
            self.assertEqual(advice["usual"]["price"], round(normal * 0.2))
            self.assertIn(advice["recommended"], advice["options"])
            self.assertEqual(chances, sorted(chances, reverse=True))
            self.assertGreaterEqual(advice["recommended"]["sale_chance"], advice["usual"]["sale_chance"] - 0.0301)
            for option in advice["options"]:
                self.assertTrue(normal * 0.2 - 1 <= option["price"] < normal * 0.7, option)
                self.assertTrue(option["price"] <= option["expected_winning_bid"] <= normal * 0.7 + 1, option)
            self.assertIn("simulated", advice["data_note"])
        self.assertEqual(self.call("admin", "GET", "/manage").json()["listings"], [])

    def test_every_advised_price_is_accepted_for_a_listing(self) -> None:
        for price in (10, 333, 1000):
            for option in self.advice(price_per_portion=price).json()["options"]:
                self.create(price_per_portion=price, starting_price=option["price"])

    def test_price_advice_uses_finished_auctions_only(self) -> None:
        for amount in (300, 500):
            self.bid("nimal", self.create(), amount)
        self.bid("nimal", self.create(closes_at=self.now + timedelta(minutes=2)), 300)  # a 2 minute test
        cancelled = self.create()
        self.call("admin", "POST", f"/manage/{cancelled}/cancel", json={"reason": "Mistake"})
        self.now += timedelta(minutes=16)
        self.assertEqual(self.advice().json()["finished_auctions_used"], 0)
        self.create()
        self.assertEqual(self.advice().json()["finished_auctions_used"], 0)  # still open
        self.now += timedelta(minutes=16)
        with patch("app.services.auctions.price_model.recommend", wraps=price_model.recommend) as model:
            self.assertEqual(self.advice().json()["finished_auctions_used"], 3)
        features = model.call_args.args[0]
        self.assertAlmostEqual(features["recent_bidders"], 2 / 3)
        self.assertAlmostEqual(features["recent_start_share"], 0.2)
        self.assertAlmostEqual(features["recent_winning_share"], 0.4)
        self.assertAlmostEqual(features["opening_hour"], 21 + 2 / 60)

    def test_price_advice_says_when_it_is_guessing(self) -> None:
        self.assertEqual(self.advice().json()["outside_training"], [])
        self.assertEqual(self.advice(portions=50, closes_at=self.now + timedelta(minutes=2)).json()["outside_training"], ["portions", "minutes_open"])
        self.assertEqual(self.advice(closes_at=self.now - timedelta(minutes=5)).status_code, 422)

    def test_auctions_work_without_the_price_model(self) -> None:
        price_model.reset_model_cache()
        self.addCleanup(price_model.reset_model_cache)
        with patch.object(price_model, "MODEL_PATH", Path("missing.joblib")):
            self.assertEqual(self.advice().status_code, 503)
            self.assertEqual(self.managed(self.create())["starting_price"], 200)

    def test_open_pages_are_told_about_a_new_bid(self) -> None:
        listing_id = self.create()
        with TestClient(app) as client, client.websocket_connect("/api/auctions/live") as socket:
            socket.send_text(self.headers["saman"]["Authorization"].removeprefix("Bearer "))
            self.assertEqual(socket.receive_json(), {"type": "ready"})
            client.post(f"/api/auctions/{listing_id}/bids", json={"amount": 300}, headers=self.headers["nimal"])
            self.assertEqual(socket.receive_json(), {"type": "changed"})

    def test_live_updates_need_a_sign_in(self) -> None:
        with self.client.websocket_connect("/api/auctions/live") as socket:
            socket.send_text("not a token")
            with self.assertRaises(WebSocketDisconnect):
                socket.receive_json()


class AuctionMigrationTest(unittest.TestCase):
    def run_migration(self, connection, direction: str = "upgrade") -> None:
        spec = importlib.util.spec_from_file_location("migration_0002", BACKEND / "alembic" / "versions" / "0002_surplus_auctions.py")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        with Operations.context(MigrationContext.configure(connection)):
            getattr(module, direction)()

    def test_creates_the_modelled_tables_only(self) -> None:
        engine = memory_engine()
        Base.metadata.create_all(engine, tables=[User.__table__, Restaurant.__table__, Dish.__table__])
        before = set(inspect(engine).get_table_names())
        with engine.begin() as connection:
            self.run_migration(connection)
        inspector = inspect(engine)
        self.assertEqual(set(inspector.get_table_names()) - before, {"surplus_listings", "surplus_bids"})
        for model in (SurplusListing, SurplusBid):
            migrated = {column["name"]: column["nullable"] for column in inspector.get_columns(model.__tablename__)}
            self.assertEqual(migrated, {column.name: column.nullable for column in model.__table__.columns})

    def test_refuses_when_a_table_exists_or_is_missing(self) -> None:
        for tables in ([SurplusListing.__table__], []):
            engine = memory_engine()
            Base.metadata.create_all(engine, tables=tables)
            with engine.begin() as connection, self.assertRaises(RuntimeError):
                self.run_migration(connection)
            self.assertNotIn("surplus_bids", inspect(engine).get_table_names())


if __name__ == "__main__":
    unittest.main()
