from datetime import date, timedelta

from fastapi import APIRouter, Depends, HTTPException, Query

from app.api.deps import require_admin

from app.ml import consumption_model as model
from app.ml import customer_model, dish_model
from app.schemas.forecast import (
    ConsumptionForecastRequest,
    ConsumptionForecastResponse,
    CustomerSuggestion,
    DishForecastResponse,
    ForecastOptions,
    IngredientForecast,
    IngredientOption,
    PurchaseItem,
    StockPlanRequest,
    StockPlanResponse,
    WeatherForecastResponse,
)
from app.services import menu_planner, weather as weather_service

router = APIRouter(prefix="/api/forecast", tags=["forecast"], dependencies=[Depends(require_admin)])


def _load_table() -> None:
    """The ingredient forecast needs the usage table; without it every forecast answers 503."""
    try:
        model.get_table()
    except FileNotFoundError as error:
        raise HTTPException(status_code=503, detail=str(error)) from error
    except Exception as error:  # unreadable or broken table
        raise HTTPException(status_code=503, detail="The usage table could not be loaded.") from error


@router.get("/options", response_model=ForecastOptions)
def forecast_options() -> ForecastOptions:
    """Restaurants, weather values, and ingredients of the usage table, with the saved test results."""
    _load_table()
    metrics = model.usage_metrics()
    if metrics is not None:
        metrics = {**metrics, "comparison": model.comparison()}
    return ForecastOptions(
        restaurants=list(model.RESTAURANT_DISTRICTS),
        weather=model.WEATHER_OPTIONS,
        ingredients=[IngredientOption(name=name, unit=model.unit_for(name)) for name in model.ingredient_names()],
        metrics=metrics,
    )


@router.get("/weather", response_model=WeatherForecastResponse)
def weather_forecast(restaurant_name: str) -> WeatherForecastResponse:
    """The coming days' weather for one restaurant's town, from Open-Meteo, as Sunny, Cloudy or Rainy."""
    if restaurant_name not in model.RESTAURANT_DISTRICTS:
        raise HTTPException(status_code=422, detail="Unknown restaurant.")
    try:
        days = weather_service.forecast(restaurant_name)
    except weather_service.WeatherUnavailable as error:
        raise HTTPException(status_code=503, detail=str(error)) from error
    return WeatherForecastResponse(
        restaurant_name=restaurant_name,
        district=model.RESTAURANT_DISTRICTS[restaurant_name],
        source=weather_service.SOURCE,
        days=days,
    )


@router.post("/consumption", response_model=ConsumptionForecastResponse)
def forecast_consumption(request: ConsumptionForecastRequest) -> ConsumptionForecastResponse:
    """Expected use per ingredient for one restaurant and day: average use per customer x customers."""
    _load_table()
    if request.restaurant_name not in model.RESTAURANT_DISTRICTS:
        raise HTTPException(status_code=422, detail="Unknown restaurant.")
    if request.weather not in model.WEATHER_OPTIONS:
        raise HTTPException(status_code=422, detail="Unknown weather value.")

    known = model.ingredient_names()
    names = request.ingredients if request.ingredients is not None else known
    unknown = [name for name in names if name not in known]
    if unknown:
        raise HTTPException(status_code=422, detail=f"Unknown ingredients: {', '.join(unknown)}")
    if not names:
        raise HTTPException(status_code=422, detail="Select at least one ingredient.")

    amounts = model.forecast_amounts(request.restaurant_name, request.estimated_customers, names)
    likely = model.likely_range()

    return ConsumptionForecastResponse(
        restaurant_name=request.restaurant_name,
        district=model.RESTAURANT_DISTRICTS[request.restaurant_name],
        forecast_date=request.forecast_date,
        day_of_week=request.forecast_date.strftime("%A"),
        forecasts=[
            IngredientForecast(
                ingredient=name,
                unit=model.unit_for(name),
                predicted_qty=round(value, 2),
                low_qty=None if likely is None else round(value * likely[0], 3),
                high_qty=None if likely is None else round(value * likely[1], 3),
            )
            for name, value in amounts.items()
        ],
    )


@router.post("/stock-plan", response_model=StockPlanResponse)
def stock_plan(request: StockPlanRequest) -> StockPlanResponse:
    """Dishes the remaining stock can make, and the stock to buy for the forecast day."""
    _load_table()
    if request.restaurant_name not in model.RESTAURANT_DISTRICTS:
        raise HTTPException(status_code=422, detail="Unknown restaurant.")
    if request.weather not in model.WEATHER_OPTIONS:
        raise HTTPException(status_code=422, detail="Unknown weather value.")

    names = model.ingredient_names()
    unknown = [name for name in request.stock if name not in names]
    if unknown:
        raise HTTPException(status_code=422, detail=f"Unknown ingredients: {', '.join(unknown)}")
    if any(quantity < 0 for quantity in request.stock.values()):
        raise HTTPException(status_code=422, detail="Stock quantities cannot be negative.")

    # The same calculation as /consumption, for every ingredient.
    needed = model.forecast_amounts(request.restaurant_name, request.estimated_customers, names)
    # The safety buffer counts once, on the need, and only for the buying list.
    buffer = 1 + request.safety_buffer_percent / 100
    needed = {name: value * buffer for name, value in needed.items()}

    purchases = [
        PurchaseItem(
            ingredient=name,
            unit=model.unit_for(name),
            in_stock=request.stock.get(name, 0.0),
            to_purchase=menu_planner.purchase_quantity(needed[name], request.stock.get(name, 0.0), model.unit_for(name)),
        )
        for name in names
    ]
    return StockPlanResponse(
        restaurant_name=request.restaurant_name,
        forecast_date=request.forecast_date,
        purchases=[item for item in purchases if item.to_purchase > 0],
        dishes=menu_planner.dish_availability(request.stock, {name: model.unit_for(name) for name in names}),
    )


@router.get("/dishes", response_model=DishForecastResponse)
def forecast_dishes(
    restaurant_name: str,
    start_date: date,
    weather: str = "Sunny",
    holiday_date: date | None = None,
    days: int = Query(default=7, ge=1, le=14),
    daily_weather: str | None = None,
    holiday_dates: str | None = None,
) -> DishForecastResponse:
    """Portions of the five menu groups (Poisson Regression) and of the 18 dishes (a fixed split), for several days.

    The weather counts for every day; daily_weather (one value per day, separated by commas) replaces it.
    A holiday counts only on its own day: the days in holiday_dates (separated by commas, empty for none), else
    holiday_date. Only the group forecast is machine learning; the split into dishes and the biryani numbers are sample assumptions.
    """
    try:
        dish_model.load()
    except FileNotFoundError as error:
        raise HTTPException(status_code=503, detail=str(error)) from error
    except Exception as error:  # unreadable or broken file
        raise HTTPException(status_code=503, detail="The dish forecast model could not be loaded.") from error
    if restaurant_name not in dish_model.restaurants():
        raise HTTPException(status_code=422, detail="Unknown restaurant.")
    per_day = [weather] * days if daily_weather is None else daily_weather.split(",")
    if len(per_day) != days:
        raise HTTPException(status_code=422, detail="Give one weather value for each day.")
    if any(value not in dish_model.weather_options() for value in per_day):
        raise HTTPException(status_code=422, detail="Unknown weather value.")
    if holiday_dates is None:
        holidays = {holiday_date}
    else:
        try:
            holidays = {date.fromisoformat(value) for value in holiday_dates.split(",") if holiday_dates}
        except ValueError as error:
            raise HTTPException(status_code=422, detail="Unknown holiday date.") from error
    dates = [start_date + timedelta(days=offset) for offset in range(days)]
    return DishForecastResponse(
        restaurant_name=restaurant_name,
        weather=weather if daily_weather is None else daily_weather,
        holiday_date=holiday_date if holiday_dates is None else None,
        suggested_buffer_percent=dish_model.SUGGESTED_BUFFER_PERCENT,
        shares_note=dish_model.note(),
        days=[{**dish_model.day_forecast(restaurant_name, day, value, day in holidays), "weather": value} for day, value in zip(dates, per_day)],
        metrics=dish_model.metrics(),
    )


@router.get("/customers", response_model=CustomerSuggestion)
def suggest_customers(restaurant_name: str, forecast_date: date, weather: str = "Sunny", is_holiday: bool = False) -> CustomerSuggestion:
    """Expected customers for one restaurant and day, from a Ridge Regression trained on daily customer counts."""
    if restaurant_name not in model.RESTAURANT_DISTRICTS:
        raise HTTPException(status_code=422, detail="Unknown restaurant.")
    if weather not in model.WEATHER_OPTIONS:
        raise HTTPException(status_code=422, detail="Unknown weather value.")
    try:
        customers = customer_model.predict_customers(restaurant_name, forecast_date, weather, is_holiday)
    except FileNotFoundError as error:
        raise HTTPException(status_code=503, detail=str(error)) from error
    except Exception as error:  # unreadable or incompatible model file
        raise HTTPException(status_code=503, detail="The customer prediction model could not be loaded.") from error
    return CustomerSuggestion(
        customers=customers,
        day_of_week=customer_model.WEEKDAYS[forecast_date.weekday()],
        model=customer_model.MODEL_NAME,
        average_error_percent=customer_model.average_error_percent(),
        warning=customer_model.WARNING,
    )
