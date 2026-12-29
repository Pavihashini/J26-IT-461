from datetime import datetime
from typing import Annotated, Literal

from pydantic import AwareDatetime, BaseModel, Field, StringConstraints

ListingState = Literal["upcoming", "live", "won", "unsold", "collected", "cancelled"]
Rupees = Annotated[int, Field(gt=0, le=10_000_000)]
ShortText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]


# ---------------------------------------------------------------- requests
class ListingCreate(BaseModel):
    source: Literal["leftover", "at_risk"]
    dish_id: int | None = Field(default=None, description="Needed for at_risk: its recipe is taken from stock.")
    item_name: ShortText | None = Field(default=None, description="Needed when there is no dish_id.")
    portions: Annotated[int, Field(ge=1, le=100)]
    price_per_portion: Annotated[int, Field(ge=10, le=100_000)] = Field(description="Normal menu price, in rupees.")
    starting_price: Rupees | None = Field(default=None, description="For the whole pack. Defaults to 20% of the normal price.")
    opens_at: AwareDatetime | None = Field(default=None, description="Defaults to now.")
    closes_at: AwareDatetime
    collect_by: AwareDatetime
    safety_confirmed: Literal[True] = Field(description="Staff checked that the food is safe until collect_by.")


class PriceAdviceRequest(BaseModel):
    item_name: ShortText
    portions: Annotated[int, Field(ge=1, le=100)]
    price_per_portion: Annotated[int, Field(ge=10, le=100_000)] = Field(description="Normal menu price, in rupees.")
    opens_at: AwareDatetime | None = Field(default=None, description="Defaults to now.")
    closes_at: AwareDatetime
    collect_by: AwareDatetime


class ListingCancel(BaseModel):
    reason: ShortText
    return_stock: bool = Field(default=False, description="Put the ingredients back. Only if the dish was not cooked.")


class BidCreate(BaseModel):
    amount: Rupees


# --------------------------------------------------------------- responses
class BidOut(BaseModel):
    id: int
    bidder: str
    amount: int
    placed_at: datetime
    mine: bool


class ListingBase(BaseModel):
    id: int
    item_name: str
    source: str
    portions: int
    reference_price: int
    starting_price: int
    maximum_price: int
    opens_at: datetime
    closes_at: datetime
    collect_by: datetime
    state: ListingState
    highest_bid: int | None
    bid_count: int


class ListingOut(ListingBase):
    """What a customer sees. Other bidders are only numbers."""

    bids: list[BidOut]
    leading: bool
    won_by_me: bool
    winner: str | None
    ended_early: bool
    cancel_reason: str | None
    pickup_code: str | None


class Market(BaseModel):
    server_time: datetime
    restaurant: str
    listings: list[ListingOut]


class PublicMarket(BaseModel):
    server_time: datetime
    listings: list[ListingBase]


class AdminBid(BaseModel):
    id: int
    customer: str
    amount: int
    placed_at: datetime


class Winner(BaseModel):
    name: str
    email: str
    phone: str | None
    amount: int


class AdminListing(ListingBase):
    dish_id: int | None
    bids: list[AdminBid]
    winner: Winner | None
    pickup_code: str
    ingredient_cost: float | None
    can_return_stock: bool
    cancel_reason: str | None
    collected_at: datetime | None


class AuctionSummary(BaseModel):
    days: int
    recovered: int
    awaiting: int
    portions_collected: int
    won_count: int
    finished_count: int


class AdminMarket(BaseModel):
    server_time: datetime
    summary: AuctionSummary
    listings: list[AdminListing]


class AtRiskUse(BaseModel):
    ingredient_name: str
    unit: str
    at_risk_quantity: float
    days_to_expiry: int
    waste_chance: float | None


class DishSuggestion(BaseModel):
    dish_id: int
    dish_name: str
    suggested_portions: int
    max_portions: int
    rescued_value: float
    at_risk: list[AtRiskUse]


class PriceOption(BaseModel):
    share: float = Field(description="Starting price as a share of the normal price.")
    price: int = Field(description="Starting price of the whole pack, in rupees.")
    sale_chance: float
    expected_winning_bid: int = Field(description="If the meal is sold.")
    expected_recovery: int = Field(description="Chance of a sale x expected winning bid.")


class PriceAdvice(BaseModel):
    recommended: PriceOption
    usual: PriceOption = Field(description="The usual starting price: 20% of the normal price.")
    options: list[PriceOption]
    finished_auctions_used: int = Field(description="How many of the restaurant's own auctions were used. 0 until there are 3.")
    outside_training: list[str] = Field(description="Inputs the training data never covered.")
    data_note: str
