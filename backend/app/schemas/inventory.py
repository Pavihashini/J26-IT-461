from datetime import date
from decimal import Decimal
from typing import Annotated, Literal

from pydantic import BaseModel, Field, StringConstraints, field_validator

Unit = Literal["kg", "g", "L", "mL", "unit"]
WasteReason = Literal["expired_stock", "spoilage", "overstocking", "excess_preparation"]
Period = Literal["day", "week", "month"]

Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
Quantity = Annotated[Decimal, Field(gt=0, max_digits=14, decimal_places=4)]
NonNegative = Annotated[Decimal, Field(ge=0, max_digits=14, decimal_places=4)]


# ---------------------------------------------------------------- requests
class DeliveryIn(BaseModel):
    """A delivery of stock: it becomes one inventory batch."""

    quantity: Quantity
    unit: Unit | None = Field(default=None, description="Defaults to the ingredient's standard unit.")
    purchase_cost_per_unit: NonNegative
    expiry_date: date | None = Field(default=None, description="Leave out when the package has no date.")
    received_date: date | None = Field(default=None, description="Defaults to today.")
    batch_reference: Annotated[str, StringConstraints(strip_whitespace=True, max_length=120)] | None = None


class ItemCreate(BaseModel):
    name: Name
    unit: Unit
    expected_weekly_usage: NonNegative = Decimal("0")
    initial_delivery: DeliveryIn | None = None


class ItemUpdate(BaseModel):
    name: Name | None = None
    unit: Unit | None = None
    expected_weekly_usage: NonNegative | None = None


class BatchUpdate(BaseModel):
    quantity_remaining: NonNegative | None = None
    expiry_date: date | None = Field(default=None, description="Send null to remove the date; leave out to keep it.")
    purchase_cost_per_unit: NonNegative | None = None
    batch_reference: Annotated[str, StringConstraints(strip_whitespace=True, max_length=120)] | None = None


class WasteCreate(BaseModel):
    ingredient_id: int
    quantity: Quantity
    unit: Unit | None = None
    reason: WasteReason
    waste_date: date | None = Field(default=None, description="Defaults to today.")
    batch_id: int | None = Field(default=None, description="Take the waste from this batch only.")
    notes: Annotated[str, StringConstraints(strip_whitespace=True, max_length=1000)] | None = None


class WasteUpdate(BaseModel):
    quantity: Quantity | None = None
    reason: WasteReason | None = None
    waste_date: date | None = None
    purchase_cost_per_unit: NonNegative | None = None
    notes: Annotated[str, StringConstraints(strip_whitespace=True, max_length=1000)] | None = None


class CookLine(BaseModel):
    ingredient_id: int
    quantity: NonNegative = Field(description="Amount to deduct, in the ingredient's standard unit.")


class CookRequest(BaseModel):
    portions: Annotated[Decimal, Field(gt=0, le=100000, max_digits=12, decimal_places=2)]
    quantities: list[CookLine] | None = Field(
        default=None, description="Optional per-ingredient overrides of the recipe quantity."
    )

    @field_validator("quantities")
    @classmethod
    def _no_duplicates(cls, lines: list[CookLine] | None) -> list[CookLine] | None:
        if lines and len({line.ingredient_id for line in lines}) != len(lines):
            raise ValueError("Each ingredient may appear only once.")
        return lines


# --------------------------------------------------------------- responses
class BatchOut(BaseModel):
    id: int
    batch_reference: str | None
    quantity_received: float
    quantity_remaining: float
    unit: str
    purchase_cost_per_unit: float
    received_date: date
    expiry_date: date | None
    days_to_expiry: int | None
    expired: bool
    expected_use_before_expiry: float | None  # None when the batch has no expiry date
    unused_at_expiry: float | None
    risk_score: int
    risk_level: str
    value_at_risk: float


class ItemOut(BaseModel):
    id: int
    name: str
    unit: str
    expected_weekly_usage: float
    stock: float
    unit_cost: float
    earliest_expiry_date: date | None
    days_to_expiry: int | None
    expected_use_before_expiry: float
    waste_last_30_days: float
    risk_score: int
    risk_level: str
    status: str
    flags: list[str]
    factors: list[str]
    recommendation: str
    at_risk_quantity: float
    value_at_risk: float
    undated_quantity: float
    days_of_cover: float | None  # None when there is no expected use
    slow_moving: bool
    slow_moving_quantity: float
    slow_moving_value: float
    batches: list[BatchOut]


class RestaurantOut(BaseModel):
    id: int
    name: str
    currency_code: str


class InventorySummary(BaseModel):
    high_count: int
    medium_count: int
    low_count: int
    understock_count: int
    slow_moving_count: int
    value_at_risk: float


class InventoryOverview(BaseModel):
    as_of: date
    restaurant: RestaurantOut
    summary: InventorySummary
    items: list[ItemOut]


class WasteOut(BaseModel):
    id: int
    ingredient_id: int | None
    ingredient_name: str
    inventory_batch_id: int | None
    quantity: float
    unit: str
    purchase_cost_per_unit: float
    reason: str
    waste_date: date
    notes: str | None
    loss: float


class WasteResult(BaseModel):
    records: list[WasteOut]
    item: ItemOut | None


class RecipeLineOut(BaseModel):
    ingredient_id: int
    ingredient_name: str
    quantity_per_portion: float
    unit: str
    ingredient_unit: str
    ingredient_active: bool


class DishOut(BaseModel):
    id: int
    name: str
    recipe: list[RecipeLineOut]


class CookUsage(BaseModel):
    ingredient_id: int
    ingredient_name: str
    used: float
    unit: str
    stock_before: float
    stock_after: float


class CookResult(BaseModel):
    dish_id: int
    dish_name: str
    portions: float
    usage: list[CookUsage]


class FeatureEffect(BaseModel):
    feature: str
    value: float
    effect: float  # change of the chance, 0.1 means 10 points up


class WasteRiskExplanation(BaseModel):
    """SHAP values: base plus all effects is the batch's probability."""

    base: float
    effects: list[FeatureEffect]


class BatchWasteRisk(BaseModel):
    batch_id: int
    ingredient_id: int
    probability: float | None
    alert: bool
    reason: str | None  # why there is no probability
    explanation: WasteRiskExplanation | None = None


class WasteRisk(BaseModel):
    model: str
    alert_limit: float
    average_precision: float
    precision: float
    recall: float
    rule_score_average_precision: float
    data_note: str
    batches: list[BatchWasteRisk]


class ReasonTotal(BaseModel):
    reason: str
    cost: float
    share_percent: float


class IngredientTotal(BaseModel):
    ingredient_id: int | None
    name: str
    cost: float
    records: int


class TrendPoint(BaseModel):
    date: date
    cost: float


class RiskValueRow(BaseModel):
    ingredient_id: int
    name: str
    unit: str
    risk_level: str
    at_risk_quantity: float
    days_to_expiry: int | None
    value_at_risk: float


class PriorityRow(BaseModel):
    ingredient_id: int
    name: str
    recorded_loss: float
    value_at_risk: float
    recommendation: str


class CostSavingsReport(BaseModel):
    period: Period
    from_date: date
    to_date: date
    currency_code: str
    recorded_waste_cost: float
    record_count: int
    quantity_wasted: float
    average_record_cost: float
    reduction_percent: float
    potential_savings: float
    inventory_value_at_risk: float
    by_reason: list[ReasonTotal]
    by_ingredient: list[IngredientTotal]
    trend: list[TrendPoint]
    value_at_risk_items: list[RiskValueRow]
    priorities: list[PriorityRow]
    records: list[WasteOut]
