import asyncio
import importlib.util
import unittest
import warnings
from datetime import date, timedelta
from decimal import Decimal
from pathlib import Path
from unittest.mock import patch

from alembic.migration import MigrationContext
from alembic.operations import Operations
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, func, inspect, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.security import hash_password
from app.db.base import Base
from app.db.session import get_db
from app.main import app, lifespan
from app.models.inventory import Dish, Ingredient, InventoryBatch, RecipeIngredient, Restaurant, WasteRecord
from app.models.user import ROLE_ADMIN, ROLE_USER, User
from app.services import inventory as rules

TODAY = date(2026, 6, 10)
ADMIN_HASH = hash_password("admin-pass-1")  # hashed once; hashing is deliberately slow
GUEST_HASH = hash_password("guest-pass-1")
BACKEND = Path(__file__).resolve().parents[1]
INVENTORY_TABLES = {"restaurants", "dishes", "ingredients", "recipe_ingredients", "inventory_batches", "waste_records"}

warnings.filterwarnings("ignore", message="Dialect sqlite.*does \\*not\\* support Decimal")


def in_days(offset: int) -> str:
    return (TODAY + timedelta(days=offset)).isoformat()


def memory_engine():
    return create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)


class RiskRulesTest(unittest.TestCase):
    def test_expiry_points_bands(self) -> None:
        expected = {0: 55, 1: 55, 2: 45, 3: 45, 4: 30, 7: 30, 8: 15, 14: 15, 15: 5, 90: 5}
        for days, points in expected.items():
            self.assertEqual(rules.expiry_points(days), points, f"{days} days")

    def test_risk_levels(self) -> None:
        self.assertEqual(rules.risk_level(70), "High")
        self.assertEqual(rules.risk_level(69), "Medium")
        self.assertEqual(rules.risk_level(40), "Medium")
        self.assertEqual(rules.risk_level(39), "Low")

    def test_batch_score_parts_and_cap(self) -> None:
        zero = Decimal("0")
        self.assertEqual(rules.batch_risk_score(-1, Decimal("4"), Decimal("4"), zero), 100)  # expired
        self.assertEqual(rules.batch_risk_score(30, Decimal("4"), zero, zero), 5)
        self.assertEqual(rules.batch_risk_score(1, Decimal("4"), Decimal("4"), zero), 95)  # 55 + all 40
        self.assertEqual(rules.batch_risk_score(1, Decimal("4"), Decimal("2"), zero), 75)  # 55 + half of 40
        self.assertEqual(rules.batch_risk_score(1, Decimal("4"), Decimal("4"), Decimal("10")), 100)  # capped

    def test_waste_history_points_are_capped_at_ten(self) -> None:
        self.assertEqual(rules.waste_history_points(Decimal("0"), Decimal("7")), 0)
        self.assertEqual(rules.waste_history_points(Decimal("1000"), Decimal("7")), 10)
        self.assertEqual(rules.waste_history_points(Decimal("1"), Decimal("0")), 10)
        self.assertEqual(rules.waste_history_points(Decimal("15"), Decimal("7")), Decimal("5"))  # 15 of 30 expected


class InventoryApiTest(unittest.TestCase):
    """Runs against an in-memory SQLite database, never the real Neon database."""

    def setUp(self) -> None:
        self.engine = memory_engine()
        Base.metadata.create_all(self.engine)
        self.session_factory = sessionmaker(bind=self.engine, expire_on_commit=False)

        def override_db():
            with self.session_factory() as db:
                yield db

        app.dependency_overrides[get_db] = override_db
        self.today_patch = patch("app.api.routes.inventory._today", return_value=TODAY)
        self.today_patch.start()
        self.client = TestClient(app)

        with self.session_factory() as db:
            db.add(Restaurant(name="Green Room Bistro", currency_code="LKR"))
            db.add(User(full_name="Admin", email="admin@example.com", password_hash=ADMIN_HASH, role=ROLE_ADMIN))
            db.add(User(full_name="Guest", email="guest@example.com", password_hash=GUEST_HASH, role=ROLE_USER))
            db.commit()
        self.headers = self.login("admin@example.com", "admin-pass-1")

    def tearDown(self) -> None:
        self.today_patch.stop()
        app.dependency_overrides.clear()
        self.engine.dispose()

    # helpers
    def login(self, email: str, password: str) -> dict:
        token = self.client.post("/api/auth/login", json={"email": email, "password": password}).json()["access_token"]
        return {"Authorization": f"Bearer {token}"}

    def call(self, method: str, path: str, **kwargs):
        return self.client.request(method, f"/api/inventory{path}", headers=self.headers, **kwargs)

    def add_item(self, name: str = "Chicken", unit: str = "kg", weekly: float = 7) -> int:
        response = self.call("POST", "/items", json={"name": name, "unit": unit, "expected_weekly_usage": weekly})
        self.assertEqual(response.status_code, 201, response.text)
        return response.json()["id"]

    def deliver(self, item_id: int, quantity: float, expiry_days: int, cost: float = 100, received_days_ago: int = 0, **extra) -> dict:
        body = {
            "quantity": quantity,
            "purchase_cost_per_unit": cost,
            "expiry_date": in_days(expiry_days),
            "received_date": in_days(-received_days_ago),
            **extra,
        }
        response = self.call("POST", f"/items/{item_id}/deliveries", json=body)
        self.assertEqual(response.status_code, 201, response.text)
        return response.json()

    def item(self, item_id: int) -> dict:
        items = self.call("GET", "/items").json()["items"]
        return next(item for item in items if item["id"] == item_id)

    def waste(self, item_id: int, quantity: float, reason: str = "spoilage", **extra):
        return self.call("POST", "/waste", json={"ingredient_id": item_id, "quantity": quantity, "reason": reason, **extra})

    # access
    def test_admin_only(self) -> None:
        self.assertEqual(self.client.get("/api/inventory/items").status_code, 401)
        guest = self.login("guest@example.com", "guest-pass-1")
        self.assertEqual(self.client.get("/api/inventory/items", headers=guest).status_code, 403)
        self.assertEqual(self.client.post("/api/inventory/waste", headers=guest, json={}).status_code, 403)
        self.assertEqual(self.call("GET", "/items").status_code, 200)

    # risk
    def test_item_takes_its_riskiest_batch(self) -> None:
        item_id = self.add_item(weekly=7)  # one unit a day
        self.deliver(item_id, 5, expiry_days=2)  # 2 used before expiry, 3 unused -> 45 + 40 * 0.6 = 69
        self.deliver(item_id, 10, expiry_days=30)  # all used before expiry -> 5
        item = self.item(item_id)
        self.assertEqual([batch["risk_score"] for batch in item["batches"]], [69, 5])
        self.assertEqual(item["risk_score"], 69)
        self.assertEqual(item["risk_level"], "Medium")
        self.assertAlmostEqual(item["batches"][0]["unused_at_expiry"], 3)
        self.assertAlmostEqual(item["value_at_risk"], 300)  # 3 unused x 100
        self.assertEqual(item["stock"], 15)

    def test_expired_stock_scores_100(self) -> None:
        item_id = self.add_item(weekly=0)
        self.deliver(item_id, 4, expiry_days=-1, cost=50, received_days_ago=5)
        item = self.item(item_id)
        self.assertEqual(item["risk_score"], 100)
        self.assertEqual(item["risk_level"], "High")
        self.assertIn("Expired stock", item["flags"])
        self.assertAlmostEqual(item["value_at_risk"], 200)
        self.assertEqual(self.call("GET", "/items").json()["summary"]["high_count"], 1)

    def test_recent_waste_adds_up_to_ten_points(self) -> None:
        item_id = self.add_item(weekly=7)  # 30 expected over 30 days
        self.deliver(item_id, 20, expiry_days=60)  # all of it is used before expiry: 5 expiry points only
        self.assertEqual(self.item(item_id)["risk_score"], 5)
        self.assertEqual(self.waste(item_id, 15).status_code, 201)  # half of a month's use -> 5 more points
        self.assertEqual(self.item(item_id)["risk_score"], 10)

    # waste
    def test_waste_takes_first_expiring_batch_first_in_one_transaction(self) -> None:
        item_id = self.add_item()
        self.deliver(item_id, 3, expiry_days=2, cost=100)
        self.deliver(item_id, 5, expiry_days=10, cost=200)
        response = self.waste(item_id, 4)
        self.assertEqual(response.status_code, 201, response.text)
        records = response.json()["records"]
        self.assertEqual([(r["quantity"], r["purchase_cost_per_unit"]) for r in records], [(3.0, 100.0), (1.0, 200.0)])
        item = response.json()["item"]
        self.assertEqual(item["stock"], 4)
        self.assertEqual(len(item["batches"]), 1)  # the first batch is used up
        self.assertAlmostEqual(item["batches"][0]["quantity_remaining"], 4)

    def test_waste_more_than_stock_changes_nothing(self) -> None:
        item_id = self.add_item()
        self.deliver(item_id, 3, expiry_days=2)
        response = self.waste(item_id, 3.5)
        self.assertEqual(response.status_code, 409)
        self.assertEqual(self.item(item_id)["stock"], 3)
        self.assertEqual(self.call("GET", "/waste").json(), [])

    def test_waste_can_target_one_batch_and_rejects_bad_input(self) -> None:
        item_id = self.add_item()
        first = self.deliver(item_id, 3, expiry_days=2)["batches"][0]["id"]
        self.deliver(item_id, 5, expiry_days=10)
        self.assertEqual(self.waste(item_id, 4, batch_id=first).status_code, 409)
        self.assertEqual(self.waste(item_id, 0).status_code, 422)
        self.assertEqual(self.waste(item_id, 1, reason="mystery").status_code, 422)
        self.assertEqual(self.waste(item_id, 1, waste_date=in_days(1)).status_code, 422)
        self.assertEqual(self.waste(item_id, 2, batch_id=first).status_code, 201)
        self.assertEqual(self.item(item_id)["batches"][0]["quantity_remaining"], 1)

    def test_waste_correction_moves_stock_with_it(self) -> None:
        item_id = self.add_item()
        self.deliver(item_id, 10, expiry_days=5, cost=100)
        record = self.waste(item_id, 2).json()["records"][0]
        self.assertEqual(self.item(item_id)["stock"], 8)

        corrected = self.call("PATCH", f"/waste/{record['id']}", json={"quantity": 3, "reason": "overstocking", "purchase_cost_per_unit": 150})
        self.assertEqual(corrected.status_code, 200, corrected.text)
        self.assertEqual(corrected.json()["reason"], "overstocking")
        self.assertAlmostEqual(corrected.json()["loss"], 450)
        self.assertEqual(self.item(item_id)["stock"], 7)

        self.assertEqual(self.call("PATCH", f"/waste/{record['id']}", json={"quantity": 11}).status_code, 409)
        self.assertEqual(self.item(item_id)["stock"], 7)
        self.assertEqual(self.call("PATCH", f"/waste/{record['id']}", json={"quantity": 0.5}).status_code, 200)
        self.assertEqual(self.item(item_id)["stock"], 9.5)

    # items, deliveries, batches
    def test_item_names_are_unique_and_units_checked(self) -> None:
        self.add_item("Rice")
        response = self.call("POST", "/items", json={"name": "  rice ", "unit": "kg", "expected_weekly_usage": 1})
        self.assertEqual(response.status_code, 409)
        item_id = self.add_item("Milk", "L")
        bad = self.call("POST", f"/items/{item_id}/deliveries", json={"quantity": 1, "unit": "kg", "purchase_cost_per_unit": 1, "expiry_date": in_days(3)})
        self.assertEqual(bad.status_code, 422)

    def test_delivery_converts_compatible_units(self) -> None:
        item_id = self.add_item("Flour", "kg")
        item = self.deliver(item_id, 500, expiry_days=30, cost=2, unit="g")  # 500 g at Rs. 2 per g
        batch = item["batches"][0]
        self.assertAlmostEqual(batch["quantity_received"], 0.5)
        self.assertAlmostEqual(batch["purchase_cost_per_unit"], 2000)
        self.assertEqual(batch["unit"], "kg")

    def test_batch_correction_rules(self) -> None:
        item_id = self.add_item()
        batch = self.deliver(item_id, 10, expiry_days=5)["batches"][0]["id"]
        self.assertEqual(self.call("PATCH", f"/batches/{batch}", json={"quantity_remaining": 11}).status_code, 409)
        self.assertEqual(self.call("PATCH", f"/batches/{batch}", json={"expiry_date": in_days(-3)}).status_code, 422)
        fixed = self.call("PATCH", f"/batches/{batch}", json={"quantity_remaining": 6, "expiry_date": in_days(9), "purchase_cost_per_unit": 120, "batch_reference": "INV-7"})
        self.assertEqual(fixed.status_code, 200, fixed.text)
        corrected = fixed.json()["batches"][0]
        self.assertEqual((corrected["quantity_remaining"], corrected["days_to_expiry"], corrected["batch_reference"]), (6, 9, "INV-7"))
        self.assertEqual(self.call("PATCH", "/batches/999999", json={"quantity_remaining": 1}).status_code, 404)

    def test_removing_an_item_hides_it_but_keeps_waste_history(self) -> None:
        item_id = self.add_item("Tomatoes")
        self.deliver(item_id, 10, expiry_days=3, cost=450)
        self.waste(item_id, 2)
        self.assertEqual(self.call("DELETE", f"/items/{item_id}").status_code, 204)
        self.assertEqual(self.call("GET", "/items").json()["items"], [])
        records = self.call("GET", "/waste").json()
        self.assertEqual([(r["ingredient_name"], r["quantity"]) for r in records], [("Tomatoes", 2.0)])
        self.assertEqual(self.call("GET", "/reports/cost-savings?period=week").json()["record_count"], 1)
        self.assertEqual(self.call("DELETE", f"/items/{item_id}").status_code, 404)
        self.assertEqual(self.waste(item_id, 1).status_code, 404)

        again = self.call("POST", "/items", json={"name": "tomatoes", "unit": "kg", "expected_weekly_usage": 4})
        self.assertEqual(again.status_code, 201)
        self.assertEqual(again.json()["id"], item_id)  # the same item, history intact
        self.assertEqual(len(self.call("GET", "/items").json()["items"]), 1)

    def test_item_edit_changes_name_usage_and_locks_unit_when_stocked(self) -> None:
        item_id = self.add_item("Beans", "kg")
        edited = self.call("PATCH", f"/items/{item_id}", json={"name": "Green beans", "expected_weekly_usage": 9, "unit": "g"})
        self.assertEqual(edited.status_code, 200)  # still empty, so the unit may change
        self.assertEqual((edited.json()["name"], edited.json()["unit"], edited.json()["expected_weekly_usage"]), ("Green beans", "g", 9))
        self.deliver(item_id, 100, expiry_days=4)
        self.assertEqual(self.call("PATCH", f"/items/{item_id}", json={"unit": "kg"}).status_code, 409)

    # stock without an expiry date, and slow-moving stock
    def deliver_undated(self, item_id: int, quantity: float, cost: float = 100, received_days_ago: int = 0) -> dict:
        body = {"quantity": quantity, "purchase_cost_per_unit": cost, "received_date": in_days(-received_days_ago)}
        response = self.call("POST", f"/items/{item_id}/deliveries", json=body)
        self.assertEqual(response.status_code, 201, response.text)
        return response.json()

    def test_delivery_without_a_date_is_kept_apart_from_expiry_risk(self) -> None:
        item = self.deliver_undated(self.add_item("Salt", weekly=7), 10)
        batch = item["batches"][0]
        self.assertEqual((batch["expiry_date"], batch["days_to_expiry"], batch["unused_at_expiry"], batch["expired"]), (None, None, None, False))
        self.assertEqual((item["earliest_expiry_date"], item["days_to_expiry"], item["value_at_risk"]), (None, None, 0))
        self.assertEqual((item["undated_quantity"], item["risk_score"], item["risk_level"], item["slow_moving"]), (10, 5, "Low", False))
        self.assertIn("10 kg has no expiry date", item["factors"])
        report = self.call("GET", "/reports/cost-savings?period=week")
        self.assertEqual(report.status_code, 200, report.text)

    def test_stock_over_30_days_of_use_is_slow_moving(self) -> None:
        item_id = self.add_item("Salt", weekly=7)  # 1 kg a day
        self.assertFalse(self.deliver_undated(item_id, 30)["slow_moving"])
        item = self.deliver_undated(item_id, 30, cost=50)
        self.assertTrue(item["slow_moving"])
        self.assertIn("Slow moving", item["flags"])
        self.assertEqual((item["days_of_cover"], item["slow_moving_quantity"], item["slow_moving_value"]), (60, 30, 1500))
        self.assertEqual((item["risk_score"], item["risk_level"], item["value_at_risk"]), (45, "Medium", 0))  # second batch: 5 + 40
        self.assertEqual(self.call("GET", "/items").json()["summary"]["slow_moving_count"], 1)

    def test_slow_moving_also_covers_dated_stock_and_items_without_use(self) -> None:
        rice = self.add_item("Rice", weekly=7)
        item = self.deliver(rice, 40, 200)
        self.assertEqual((item["slow_moving"], item["slow_moving_quantity"], item["risk_score"]), (True, 10, 5))  # the dated score is unchanged
        spice = self.deliver_undated(self.add_item("Spice", weekly=0), 2)
        self.assertEqual((spice["slow_moving"], spice["days_of_cover"], spice["slow_moving_quantity"]), (True, None, 2))
        old = self.deliver(self.add_item("Milk", weekly=0), 5, -1, received_days_ago=5)
        self.assertFalse(old["slow_moving"])  # expired stock has its own warning

    def test_dated_stock_is_used_before_undated_and_oldest_undated_next(self) -> None:
        item_id = self.add_item("Salt", weekly=7)
        self.deliver_undated(item_id, 4, received_days_ago=1)
        self.deliver_undated(item_id, 4, received_days_ago=9)
        self.deliver(item_id, 4, 20)
        self.deliver(item_id, 4, -1, received_days_ago=9)  # expired: never cooked
        dish = self.make_dish([(item_id, "1", "kg")])
        response = self.call("POST", f"/dishes/{dish}/cook", json={"portions": 6})
        self.assertEqual(response.status_code, 200, response.text)
        left = {(b["expiry_date"], b["received_date"]): b["quantity_remaining"] for b in self.item(item_id)["batches"]}
        self.assertEqual(left, {(in_days(-1), in_days(-9)): 4, (None, in_days(-9)): 2, (None, in_days(-1)): 4})
        self.assertEqual(self.call("POST", f"/dishes/{dish}/cook", json={"portions": 7}).status_code, 409)

    def test_a_date_can_be_added_and_removed_later(self) -> None:
        item_id = self.add_item("Salt")
        batch_id = self.deliver_undated(item_id, 4)["batches"][0]["id"]
        edit = lambda body: self.call("PATCH", f"/batches/{batch_id}", json=body)
        self.assertEqual(edit({"expiry_date": in_days(5)}).json()["days_to_expiry"], 5)
        self.assertEqual(edit({"quantity_remaining": 3}).json()["days_to_expiry"], 5)  # left out: kept
        self.assertIsNone(edit({"expiry_date": None}).json()["days_to_expiry"])
        self.assertEqual(edit({"expiry_date": in_days(-1)}).status_code, 422)

    # cooking
    def make_dish(self, lines: list[tuple[int, str, str]]) -> int:
        with self.session_factory() as db:
            restaurant = db.scalars(select(Restaurant)).first()
            dish = Dish(restaurant_id=restaurant.id, name="Fried rice")
            for ingredient_id, quantity, unit in lines:
                dish.recipe.append(RecipeIngredient(ingredient_id=ingredient_id, quantity_per_portion=Decimal(quantity), unit=unit))
            db.add(dish)
            db.commit()
            return dish.id

    def test_cooking_never_uses_expired_stock_and_is_all_or_nothing(self) -> None:
        rice = self.add_item("Rice", "kg")
        eggs = self.add_item("Eggs", "unit")
        self.deliver(rice, 3, expiry_days=-1, received_days_ago=5)  # expired: must not be used
        self.deliver(rice, 1, expiry_days=5)
        self.deliver(eggs, 20, expiry_days=5)
        dish = self.make_dish([(rice, "0.2", "kg"), (eggs, "1", "unit")])

        short = self.call("POST", f"/dishes/{dish}/cook", json={"portions": 10})  # needs 2 kg, only 1 unexpired
        self.assertEqual(short.status_code, 409)
        self.assertIn("Rice", short.json()["detail"])
        self.assertIn("Nothing was deducted", short.json()["detail"])
        self.assertEqual((self.item(rice)["stock"], self.item(eggs)["stock"]), (4, 20))

        done = self.call("POST", f"/dishes/{dish}/cook", json={"portions": 5})
        self.assertEqual(done.status_code, 200, done.text)
        self.assertEqual({u["ingredient_name"]: u["used"] for u in done.json()["usage"]}, {"Rice": 1.0, "Eggs": 5.0})
        rice_item = self.item(rice)
        self.assertEqual(rice_item["stock"], 3)
        self.assertEqual([batch["expired"] for batch in rice_item["batches"]], [True])  # only the expired batch is left
        self.assertEqual(self.item(eggs)["stock"], 15)

    def test_cooking_takes_first_expiring_batch_and_accepts_overrides(self) -> None:
        rice = self.add_item("Rice", "kg")
        self.deliver(rice, 1, expiry_days=2)
        self.deliver(rice, 5, expiry_days=20)
        dish = self.make_dish([(rice, "0.5", "kg")])
        response = self.call("POST", f"/dishes/{dish}/cook", json={"portions": 2, "quantities": [{"ingredient_id": rice, "quantity": 1.5}]})
        self.assertEqual(response.status_code, 200, response.text)
        batches = self.item(rice)["batches"]
        self.assertEqual([batch["quantity_remaining"] for batch in batches], [4.5])
        self.assertEqual(self.call("POST", f"/dishes/{dish}/cook", json={"portions": 0}).status_code, 422)
        self.assertEqual(self.call("POST", "/dishes/999/cook", json={"portions": 1}).status_code, 404)
        self.assertEqual(self.call("POST", f"/dishes/{dish}/cook", json={"portions": 1, "quantities": [{"ingredient_id": 999, "quantity": 1}]}).status_code, 422)

    def test_cooking_refuses_removed_ingredients(self) -> None:
        rice = self.add_item("Rice", "kg")
        self.deliver(rice, 5, expiry_days=20)
        dish = self.make_dish([(rice, "0.5", "kg")])
        self.call("DELETE", f"/items/{rice}")
        self.assertEqual(self.call("POST", f"/dishes/{dish}/cook", json={"portions": 1}).status_code, 409)

    def test_dish_list_shows_recipe_lines(self) -> None:
        rice = self.add_item("Rice", "kg")
        self.make_dish([(rice, "0.2", "kg")])
        dishes = self.call("GET", "/dishes").json()
        self.assertEqual(dishes[0]["name"], "Fried rice")
        self.assertEqual(dishes[0]["recipe"][0]["ingredient_name"], "Rice")

    # report
    def test_cost_savings_report_keeps_recorded_waste_and_value_at_risk_apart(self) -> None:
        item_id = self.add_item("Chicken", weekly=7)
        self.deliver(item_id, 20, expiry_days=2, cost=100)
        self.waste(item_id, 4, reason="expired_stock")  # today, cost 400
        self.waste(item_id, 2, reason="spoilage", waste_date=in_days(-3))  # cost 200
        self.waste(item_id, 1, reason="spoilage", waste_date=in_days(-15))  # only in the 30-day window

        day = self.call("GET", "/reports/cost-savings?period=day").json()
        week = self.call("GET", "/reports/cost-savings?period=week&reduction_percent=25").json()
        month = self.call("GET", "/reports/cost-savings?period=month").json()
        self.assertEqual((day["record_count"], week["record_count"], month["record_count"]), (1, 2, 3))
        self.assertAlmostEqual(day["recorded_waste_cost"], 400)
        self.assertAlmostEqual(week["recorded_waste_cost"], 600)
        self.assertAlmostEqual(week["potential_savings"], 150)
        self.assertAlmostEqual(month["recorded_waste_cost"], 700)
        self.assertEqual([row["reason"] for row in week["by_reason"]], ["expired_stock", "spoilage"])
        self.assertAlmostEqual(sum(row["share_percent"] for row in week["by_reason"]), 100, places=1)
        self.assertEqual([point["date"] for point in week["trend"]], [in_days(-3), in_days(0)])
        self.assertEqual(week["by_ingredient"][0]["name"], "Chicken")

        # 13 kg remain; 2 are used before expiry (1 per day); 11 are at risk. Not counted as waste.
        self.assertAlmostEqual(week["inventory_value_at_risk"], 1100)
        self.assertEqual(week["value_at_risk_items"][0]["name"], "Chicken")
        self.assertAlmostEqual(week["priorities"][0]["recorded_loss"], 600)
        self.assertAlmostEqual(week["priorities"][0]["value_at_risk"], 1100)
        self.assertEqual(self.call("GET", "/reports/cost-savings?period=year").status_code, 422)
        self.assertEqual(self.call("GET", "/reports/cost-savings?reduction_percent=101").status_code, 422)

    def test_empty_report_is_all_zero(self) -> None:
        report = self.call("GET", "/reports/cost-savings?period=day").json()
        self.assertEqual((report["recorded_waste_cost"], report["potential_savings"], report["record_count"]), (0, 0, 0))
        self.assertEqual(report["records"], [])


class DatabaseSetupTest(unittest.TestCase):
    def run_migration(self, connection, direction: str = "upgrade") -> None:
        spec = importlib.util.spec_from_file_location("migration_0001", BACKEND / "alembic" / "versions" / "0001_inventory_tables.py")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        with Operations.context(MigrationContext.configure(connection)):
            getattr(module, direction)()

    def test_migration_creates_the_modelled_tables_and_the_restaurant(self) -> None:
        engine = memory_engine()
        with engine.begin() as connection:
            self.run_migration(connection)
        inspector = inspect(engine)
        self.assertTrue(INVENTORY_TABLES.issubset(inspector.get_table_names()))
        for name in INVENTORY_TABLES:
            migrated = {column["name"] for column in inspector.get_columns(name)}
            self.assertEqual(migrated, {column.name for column in Base.metadata.tables[name].columns}, name)
        with engine.connect() as connection:
            names = connection.execute(select(Restaurant.__table__.c.name)).scalars().all()
        self.assertEqual(names, ["Green Room Bistro"])

    def test_migration_refuses_to_touch_existing_tables(self) -> None:
        engine = memory_engine()
        Base.metadata.create_all(engine, tables=[Ingredient.__table__])  # a table of the same name already exists
        with engine.begin() as connection:
            with self.assertRaises(RuntimeError):
                self.run_migration(connection)
        self.assertNotIn("restaurants", inspect(engine).get_table_names())

    def test_optional_expiry_migration_keeps_rows_and_refuses_to_undo_with_undated_stock(self) -> None:
        spec = importlib.util.spec_from_file_location("migration_0003", BACKEND / "alembic" / "versions" / "0003_optional_expiry_date.py")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        row = "INSERT INTO inventory_batches (restaurant_id, ingredient_id, quantity_received, quantity_remaining, unit, purchase_cost_per_unit, received_date, expiry_date) VALUES (1, 1, 5, 5, 'kg', 100, '2026-06-01', {})"
        with memory_engine().connect() as connection:
            self.run_migration(connection)
            connection.exec_driver_sql(row.format("'2026-06-09'"))
            with Operations.context(MigrationContext.configure(connection)):
                module.upgrade()
                connection.exec_driver_sql(row.format("NULL"))
                self.assertEqual(connection.exec_driver_sql("SELECT expiry_date FROM inventory_batches ORDER BY id").scalars().all(), ["2026-06-09", None])
                with self.assertRaises(RuntimeError):
                    module.downgrade()
                connection.exec_driver_sql("DELETE FROM inventory_batches WHERE expiry_date IS NULL")
                module.downgrade()
            columns = {column["name"]: column["nullable"] for column in inspect(connection).get_columns("inventory_batches")}
            self.assertFalse(columns["expiry_date"])

    def test_startup_creates_only_account_tables(self) -> None:
        engine = memory_engine()

        async def start() -> None:
            async with lifespan(app):
                pass

        with patch("app.db.session.engine", engine):
            asyncio.run(start())
        tables = set(inspect(engine).get_table_names())
        self.assertIn("users", tables)
        self.assertFalse(INVENTORY_TABLES & tables)

    def test_seed_adds_demo_data_once(self) -> None:
        import seed_inventory

        engine = memory_engine()
        Base.metadata.create_all(engine)
        factory = sessionmaker(bind=engine, expire_on_commit=False)
        with factory() as db:
            db.add(Restaurant(name="Green Room Bistro", currency_code="LKR"))
            db.commit()
            first = seed_inventory.seed(db, TODAY)
            counts = [db.scalar(select(func.count()).select_from(table)) for table in (Ingredient, InventoryBatch, Dish, RecipeIngredient, WasteRecord)]
            second = seed_inventory.seed(db, TODAY)
            again = [db.scalar(select(func.count()).select_from(table)) for table in (Ingredient, InventoryBatch, Dish, RecipeIngredient, WasteRecord)]
        self.assertIn("Added", first)
        self.assertEqual(counts[:3], [len(seed_inventory.INGREDIENTS), len(seed_inventory.INGREDIENTS), len(seed_inventory.DISHES)])
        self.assertGreater(counts[3], 0)
        self.assertIn("Nothing was changed", second)
        self.assertEqual(counts, again)

    def test_seed_needs_a_restaurant(self) -> None:
        import seed_inventory

        engine = memory_engine()
        Base.metadata.create_all(engine)
        with sessionmaker(bind=engine)() as db:
            self.assertIn("alembic upgrade head", seed_inventory.seed(db, TODAY))


if __name__ == "__main__":
    unittest.main()
