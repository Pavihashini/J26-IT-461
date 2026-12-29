import asyncio
from datetime import datetime, timezone
from typing import Annotated

import jwt
from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, WebSocket, WebSocketDisconnect, status
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.deps import get_current_user, require_admin
from app.core.security import decode_access_token
from app.db.session import get_db
from app.models.user import ROLE_USER, User
from app.schemas.auction import AdminMarket, BidCreate, DishSuggestion, ListingCancel, ListingCreate, ListingOut, Market, PriceAdvice, PriceAdviceRequest, PublicMarket
from app.services import auctions as service
from app.services.inventory import get_restaurant
from app.services.live_updates import live_updates

router = APIRouter(prefix="/api/auctions", tags=["auctions"])

DbSession = Annotated[Session, Depends(get_db)]
Admin = Annotated[User, Depends(require_admin)]
SIGN_IN_SECONDS = 10


def _now() -> datetime:
    return datetime.now(timezone.utc)


def require_customer(user: Annotated[User, Depends(get_current_user)]) -> User:
    if user.role != ROLE_USER:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only customer accounts can bid.")
    return user


Customer = Annotated[User, Depends(require_customer)]


def _commit(db: Session, message: str) -> None:
    try:
        db.commit()
    except IntegrityError as error:
        db.rollback()
        raise HTTPException(status.HTTP_409_CONFLICT, message) from error


# --------------------------------------------------------------- guests and customers
@router.get("/public", response_model=PublicMarket)
def public_market(db: DbSession) -> dict:
    """No sign-in needed: open and coming listings, without any bidder details."""
    return service.public_market(db, get_restaurant(db), _now())


@router.get("", response_model=Market)
def market(db: DbSession, user: Customer) -> dict:
    return service.customer_market(db, get_restaurant(db), user, _now())


@router.post("/{listing_id}/bids", response_model=ListingOut, status_code=status.HTTP_201_CREATED)
def place_bid(listing_id: int, payload: BidCreate, db: DbSession, user: Customer, tasks: BackgroundTasks) -> dict:
    try:
        listing = service.place_bid(db, get_restaurant(db), listing_id, user, payload.amount, _now)
    except IntegrityError as error:  # the database's own check that no two bids are equal
        db.rollback()
        raise HTTPException(status.HTTP_409_CONFLICT, "Someone bid the same amount just before you. Bid a little more.") from error
    view = service.customer_view(listing, user, _now())
    _commit(db, "Your bid could not be saved. Please try again.")
    tasks.add_task(live_updates.changed)
    return view


# --------------------------------------------------------------- admin
@router.get("/manage", response_model=AdminMarket)
def manage(db: DbSession, _: Admin) -> dict:
    return service.admin_market(db, get_restaurant(db), _now())


@router.get("/manage/suggestions", response_model=list[DishSuggestion])
def suggestions(db: DbSession, _: Admin) -> list[dict]:
    return service.suggest_dishes(db, get_restaurant(db), _now())


@router.post("/manage/price-advice", response_model=PriceAdvice)
def price_advice(payload: PriceAdviceRequest, db: DbSession, _: Admin) -> dict:
    """Saves nothing. The admin sees the advice and decides."""
    return service.advise_price(db, get_restaurant(db), payload, _now())


@router.post("/manage", status_code=status.HTTP_201_CREATED)
def create_listing(payload: ListingCreate, db: DbSession, admin: Admin, tasks: BackgroundTasks) -> dict[str, int]:
    listing = service.create_listing(db, get_restaurant(db), payload, admin, _now())
    _commit(db, "The listing could not be saved. Please check the details.")
    tasks.add_task(live_updates.changed)
    return {"id": listing.id}


@router.post("/manage/{listing_id}/cancel", status_code=status.HTTP_204_NO_CONTENT)
def cancel_listing(listing_id: int, payload: ListingCancel, db: DbSession, _: Admin, tasks: BackgroundTasks) -> None:
    service.cancel_listing(db, get_restaurant(db), listing_id, payload.reason, payload.return_stock, _now)
    _commit(db, "The listing could not be cancelled. Please try again.")
    tasks.add_task(live_updates.changed)


@router.post("/manage/{listing_id}/collected", status_code=status.HTTP_204_NO_CONTENT)
def mark_collected(listing_id: int, db: DbSession, _: Admin, tasks: BackgroundTasks) -> None:
    service.mark_collected(db, get_restaurant(db), listing_id, _now)
    _commit(db, "This could not be saved. Please try again.")
    tasks.add_task(live_updates.changed)


# --------------------------------------------------------------- live updates
@router.websocket("/live")
async def live(socket: WebSocket) -> None:
    """The page sends its sign-in token first, then only listens for "changed"."""
    await socket.accept()
    try:
        token = await asyncio.wait_for(socket.receive_text(), SIGN_IN_SECONDS)
        decode_access_token(token)
    except (asyncio.TimeoutError, jwt.PyJWTError):
        await socket.close(code=status.WS_1008_POLICY_VIOLATION)
        return
    except WebSocketDisconnect:
        return
    live_updates.add(socket)
    try:
        await socket.send_json({"type": "ready"})
        while True:
            await socket.receive_text()
    except WebSocketDisconnect:
        pass
    finally:
        live_updates.remove(socket)
