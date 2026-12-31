from datetime import date
from decimal import Decimal
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.deps import require_admin
from app.db.session import get_db
from app.ml import waste_risk_model
from app.schemas.inventory import (
    BatchUpdate,
    CookRequest,
    CookResult,
    CostSavingsReport,
    DeliveryIn,
    DishOut,
    InventoryOverview,
    ItemCreate,
    ItemOut,
    ItemUpdate,
    Period,
    WasteCreate,
    WasteOut,
    WasteResult,
    WasteRisk,
    WasteUpdate,
)
from app.services import inventory as service

router = APIRouter(prefix="/api/inventory", tags=["inventory"], dependencies=[Depends(require_admin)])

DbSession = Annotated[Session, Depends(get_db)]


def _today() -> date:
    return date.today()


def _commit(db: Session) -> None:
    try:
        db.commit()
    except IntegrityError as error:
        db.rollback()
        raise HTTPException(status.HTTP_409_CONFLICT, "That change conflicts with the existing stock data.") from error


@router.get("/items", response_model=InventoryOverview)
def list_items(db: DbSession) -> dict:
    return service.build_overview(db, service.get_restaurant(db), _today())


@router.get("/waste-risk", response_model=WasteRisk)
def waste_risk(db: DbSession) -> dict:
    """Read only. The AI chance of waste per batch, with the model's reasons; the rule score in /items does not use it."""
    today = _today()
    overview = service.build_overview(db, service.get_restaurant(db), today)
    try:
        return waste_risk_model.assess(overview["items"], today, with_reasons=True)
    except FileNotFoundError as error:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, str(error)) from error


@router.post("/items", response_model=ItemOut, status_code=status.HTTP_201_CREATED)
def add_item(payload: ItemCreate, db: DbSession) -> dict:
    restaurant, today = service.get_restaurant(db), _today()
    ingredient_id = service.create_item(db, restaurant, payload, today)
    _commit(db)
    return service.build_item(db, restaurant, ingredient_id, today)


@router.patch("/items/{ingredient_id}", response_model=ItemOut)
def edit_item(ingredient_id: int, payload: ItemUpdate, db: DbSession) -> dict:
    restaurant, today = service.get_restaurant(db), _today()
    service.update_item(db, restaurant, ingredient_id, payload)
    _commit(db)
    return service.build_item(db, restaurant, ingredient_id, today)


@router.delete("/items/{ingredient_id}", status_code=status.HTTP_204_NO_CONTENT)
def remove_item(ingredient_id: int, db: DbSession) -> Response:
    """Hides the item. Its batches and waste history are kept."""
    service.hide_item(db, service.get_restaurant(db), ingredient_id)
    _commit(db)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/items/{ingredient_id}/deliveries", response_model=ItemOut, status_code=status.HTTP_201_CREATED)
def add_delivery(ingredient_id: int, payload: DeliveryIn, db: DbSession) -> dict:
    restaurant, today = service.get_restaurant(db), _today()
    service.add_delivery(db, restaurant, ingredient_id, payload, today)
    _commit(db)
    return service.build_item(db, restaurant, ingredient_id, today)


@router.patch("/batches/{batch_id}", response_model=ItemOut)
def correct_batch(batch_id: int, payload: BatchUpdate, db: DbSession) -> dict:
    restaurant, today = service.get_restaurant(db), _today()
    ingredient_id = service.update_batch(db, restaurant, batch_id, payload, today)
    _commit(db)
    return service.build_item(db, restaurant, ingredient_id, today)


@router.get("/waste", response_model=list[WasteOut])
def list_waste(db: DbSession, period: Period | None = None) -> list[dict]:
    restaurant, today = service.get_restaurant(db), _today()
    start, end = service.period_range(period, today) if period else (None, None)
    return service.waste_views(db, restaurant, service.list_waste(db, restaurant, start, end))


@router.post("/waste", response_model=WasteResult, status_code=status.HTTP_201_CREATED)
def record_waste(payload: WasteCreate, db: DbSession) -> dict:
    restaurant, today = service.get_restaurant(db), _today()
    records = service.record_waste(db, restaurant, payload, today)
    _commit(db)
    return {
        "records": service.waste_views(db, restaurant, records),
        "item": service.build_item(db, restaurant, payload.ingredient_id, today),
    }


@router.patch("/waste/{waste_id}", response_model=WasteOut)
def correct_waste(waste_id: int, payload: WasteUpdate, db: DbSession) -> dict:
    restaurant, today = service.get_restaurant(db), _today()
    record = service.update_waste(db, restaurant, waste_id, payload, today)
    _commit(db)
    return service.waste_views(db, restaurant, [record])[0]


@router.get("/dishes", response_model=list[DishOut])
def list_dishes(db: DbSession) -> list[dict]:
    return service.list_dishes(db, service.get_restaurant(db))


@router.post("/dishes/{dish_id}/cook", response_model=CookResult)
def cook_dish(dish_id: int, payload: CookRequest, db: DbSession) -> dict:
    restaurant, today = service.get_restaurant(db), _today()
    result = service.cook_dish(db, restaurant, dish_id, payload, today)
    _commit(db)
    return result


@router.get("/reports/cost-savings", response_model=CostSavingsReport)
def cost_savings_report(
    db: DbSession,
    period: Period = "month",
    reduction_percent: Annotated[Decimal, Query(ge=0, le=100)] = Decimal("20"),
) -> dict:
    return service.build_cost_savings_report(db, service.get_restaurant(db), period, reduction_percent, _today())
