from datetime import date

from pydantic import BaseModel, Field


class ConsumptionForecastRequest(BaseModel):
    restaurant_name: str
    forecast_date: date
    estimated_customers: int = Field(ge=0, le=100000)
    weather: str = "Sunny"
    is_holiday: bool = False
    ingredients: list[str] | None = Field(
        default=None, description="Ingredient names to forecast; all ingredients in the usage table when omitted."
    )


class IngredientForecast(BaseModel):
    ingredient: str
    unit: str
    predicted_qty: float
    # Likely use (before any safety buffer); None when the saved test results are missing.
    low_qty: float | None = None
    high_qty: float | None = None


class ConsumptionForecastResponse(BaseModel):
    restaurant_name: str
    district: str
    forecast_date: date
    day_of_week: str
    forecasts: list[IngredientForecast]


class IngredientOption(BaseModel):
    name: str
    unit: str


class ForecastOptions(BaseModel):
    restaurants: list[str]
    weather: list[str]
    ingredients: list[IngredientOption]
    metrics: dict | None = None  # usage_rate_metrics.json plus "comparison" (model_comparison.json or null)


class StockPlanRequest(BaseModel):
    restaurant_name: str
    forecast_date: date
    estimated_customers: int = Field(default=200, ge=0, le=100000)
    weather: str = "Sunny"
    is_holiday: bool = False
    stock: dict[str, float] = Field(default_factory=dict, description="Remaining stock per ingredient, in the units of the usage table.")
    safety_buffer_percent: int = Field(default=0, ge=0, le=50, description="Added to each ingredient's need before the stock is taken away.")


class PurchaseItem(BaseModel):
    ingredient: str
    unit: str
    in_stock: float
    to_purchase: float


class DishPurchase(BaseModel):
    ingredient: str
    quantity: float


class DishUse(BaseModel):
    ingredient: str
    quantity_per_portion: float


class DishAvailability(BaseModel):
    dish: str
    max_portions: int
    missing: list[str]
    to_buy: list[DishPurchase]
    uses: list[DishUse] = []


class StockPlanResponse(BaseModel):
    restaurant_name: str
    forecast_date: date
    purchases: list[PurchaseItem]
    dishes: list[DishAvailability]


class CustomerSuggestion(BaseModel):
    customers: int
    day_of_week: str
    model: str
    average_error_percent: float | None = None
    warning: str


class DishGroupForecast(BaseModel):
    name: str
    predicted: int
    low: int
    high: int
    split: bool  # False: the group is not split into dishes on the page


class DishForecastItem(BaseModel):
    id: str
    group: str
    expected: int
    suggested: int
    in_data: bool  # False: not in the sales data (biryani), estimated from the fried rice forecast


class DishEffects(BaseModel):
    """Factors against an average day, for example 1.153 means 15.3% more."""

    weekday: float
    weather: float
    holiday: float
    season: float


class DishDayForecast(BaseModel):
    date: date
    weekday: str
    weather: str
    groups: list[DishGroupForecast]
    dishes: list[DishForecastItem]
    effects: DishEffects


class DishForecastResponse(BaseModel):
    restaurant_name: str
    weather: str
    holiday_date: date | None = None
    suggested_buffer_percent: int
    shares_note: str | None = None
    days: list[DishDayForecast]
    metrics: dict | None = None


class WeatherDay(BaseModel):
    date: date
    weather: str
    rain_mm: float


class WeatherForecastResponse(BaseModel):
    restaurant_name: str
    district: str
    source: str
    days: list[WeatherDay]
