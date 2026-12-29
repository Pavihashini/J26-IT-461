"""Component 03 tables: surplus listings and the bids placed on them.

Created by Alembic (migration 0002), not by Base.metadata.create_all at startup. The bid table is
called surplus_bids because the database already has an older, unrelated table named bids.

The state of a listing (upcoming, live, won, unsold ...) is never stored: it follows from the
times and the bids, so an auction closes on time even if the server is restarting at that moment.
"""

from datetime import datetime
from decimal import Decimal

from sqlalchemy import (
    JSON,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Identity,
    Index,
    Integer,
    Numeric,
    String,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.base import Base
from app.models.inventory import BigIntPK, _timestamp
from app.models.user import User

SOURCE_LEFTOVER = "leftover"  # already cooked and not sold
SOURCE_AT_RISK = "at_risk"  # cooked for the auction from stock that is about to expire


class SurplusListing(Base):
    __tablename__ = "surplus_listings"
    __table_args__ = (
        CheckConstraint("portions > 0", name="ck_surplus_listings_portions"),
        CheckConstraint("source IN ('leftover', 'at_risk')", name="ck_surplus_listings_source"),
        CheckConstraint(
            "starting_price > 0 AND starting_price < maximum_price AND maximum_price < reference_price",
            name="ck_surplus_listings_prices",
        ),
        CheckConstraint("opens_at < closes_at AND closes_at <= collect_by", name="ck_surplus_listings_times"),
        Index("ix_surplus_listings_restaurant_closes", "restaurant_id", "closes_at"),
    )

    id: Mapped[int] = mapped_column(BigIntPK, Identity(), primary_key=True)
    restaurant_id: Mapped[int] = mapped_column(ForeignKey("restaurants.id"))
    dish_id: Mapped[int | None] = mapped_column(ForeignKey("dishes.id"))
    # Kept as text too, so an old listing still reads correctly if the dish is renamed.
    item_name: Mapped[str] = mapped_column(String(200))
    source: Mapped[str] = mapped_column(String(12))
    portions: Mapped[int] = mapped_column(Integer)
    # Prices are for the whole pack: the winner takes all the portions.
    reference_price: Mapped[Decimal] = mapped_column(Numeric(14, 2))
    starting_price: Mapped[Decimal] = mapped_column(Numeric(14, 2))
    maximum_price: Mapped[Decimal] = mapped_column(Numeric(14, 2))
    opens_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    closes_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    collect_by: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    pickup_code: Mapped[str] = mapped_column(String(12))
    # For at_risk listings: [{"batch_id", "quantity"}] taken from stock, and what it had cost.
    stock_used: Mapped[list | None] = mapped_column(JSON)
    ingredient_cost: Mapped[Decimal | None] = mapped_column(Numeric(14, 2))
    won_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))  # only when the maximum was bid
    cancelled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    cancel_reason: Mapped[str | None] = mapped_column(String(200))
    collected_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_by: Mapped[int] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = _timestamp()

    bids: Mapped[list["SurplusBid"]] = relationship(back_populates="listing", order_by="SurplusBid.id")


class SurplusBid(Base):
    __tablename__ = "surplus_bids"
    __table_args__ = (
        CheckConstraint("amount > 0", name="ck_surplus_bids_amount"),
        # A second guard behind the row lock: two bids can never tie.
        UniqueConstraint("listing_id", "amount", name="uq_surplus_bids_listing_amount"),
    )

    id: Mapped[int] = mapped_column(BigIntPK, Identity(), primary_key=True)
    listing_id: Mapped[int] = mapped_column(ForeignKey("surplus_listings.id"))
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    amount: Mapped[Decimal] = mapped_column(Numeric(14, 2))
    created_at: Mapped[datetime] = _timestamp()

    listing: Mapped[SurplusListing] = relationship(back_populates="bids")
    user: Mapped[User] = relationship()
