import csv
import json
import math
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from fastapi.testclient import TestClient

from app.api.deps import require_admin
from app.main import app
from app.ml import consumption_model as model
from app.services import menu_planner

COLOMBO = "Colombo City Restaurant"
ANURADHAPURA = "Anuradhapura Rest House"


class AdminClientTest(unittest.TestCase):
    """The admin check is switched off here; login rules have their own tests."""

    @classmethod
    def setUpClass(cls) -> None:
        app.dependency_overrides[require_admin] = lambda: None
        cls.client = TestClient(app)

    @classmethod
    def tearDownClass(cls) -> None:
        app.dependency_overrides.pop(require_admin, None)

    def consumption(self, restaurant=COLOMBO, customers=470, **extra):
        body = {"restaurant_name": restaurant, "forecast_date": "2026-12-27", "estimated_customers": customers, **extra}
        return self.client.post("/api/forecast/consumption", json=body)

    def amounts(self, restaurant=COLOMBO, customers=470, **extra) -> dict[str, float]:
        response = self.consumption(restaurant, customers, **extra)
        self.assertEqual(response.status_code, 200)
        return {row["ingredient"]: row["predicted_qty"] for row in response.json()["forecasts"]}


class ConsumptionForecastTest(AdminClientTest):
    def test_options_list_the_table_categories_and_saved_results(self) -> None:
        body = self.client.get("/api/forecast/options").json()
        self.assertIn("Kandy Hill Foods", body["restaurants"])
        self.assertEqual(len(body["ingredients"]), 32)
        units = {row["name"]: row["unit"] for row in body["ingredients"]}
        self.assertEqual(units["Lime"], "kg")
        self.assertEqual(units["Bread"], "loaf_450g")
        self.assertEqual([row["name"] for row in body["ingredients"]], sorted(units))

    def test_options_metrics_are_the_two_json_files(self) -> None:
        saved = json.loads(model.METRICS_PATH.read_text(encoding="utf-8"))
        comparison = json.loads(model.COMPARISON_PATH.read_text(encoding="utf-8"))
        metrics = self.client.get("/api/forecast/options").json()["metrics"]
        self.assertEqual(metrics, {**saved, "comparison": comparison})

    def test_options_still_work_when_the_result_files_are_missing(self) -> None:
        missing = Path("missing-results.json")
        with mock.patch.object(model, "COMPARISON_PATH", missing):
            body = self.client.get("/api/forecast/options").json()
        self.assertIsNone(body["metrics"]["comparison"])
        self.assertIn("range", body["metrics"])
        with mock.patch.object(model, "METRICS_PATH", missing):
            response = self.client.get("/api/forecast/options")
        self.assertEqual(response.status_code, 200)
        self.assertIsNone(response.json()["metrics"])

    def test_consumption_forecast_returns_one_row_per_ingredient(self) -> None:
        response = self.consumption("Kandy Hill Foods", 200, weather="Rainy", ingredients=["Nadu rice", "Egg"])
        self.assertEqual(response.status_code, 200)
        forecasts = response.json()["forecasts"]
        self.assertEqual([row["ingredient"] for row in forecasts], ["Nadu rice", "Egg"])
        self.assertTrue(all(row["predicted_qty"] >= 0 for row in forecasts))

    def test_all_ingredients_are_forecast_when_none_are_chosen(self) -> None:
        self.assertEqual(sorted(self.amounts()), model.ingredient_names())

    def test_unknown_restaurant_is_rejected(self) -> None:
        self.assertEqual(self.consumption("Nope", 10).status_code, 422)

    def test_unknown_ingredient_and_weather_are_rejected(self) -> None:
        self.assertEqual(self.consumption(ingredients=["Moon dust"]).status_code, 422)
        self.assertEqual(self.consumption(weather="Snowy").status_code, 422)

    def test_stock_plan_suggests_dishes_and_purchases(self) -> None:
        response = self.client.post(
            "/api/forecast/stock-plan",
            json={
                "restaurant_name": "Kandy Hill Foods",
                "forecast_date": "2026-10-20",
                "estimated_customers": 200,
                "stock": {"Banana": 1, "Papaya": 1, "Lime": 0.25},
            },
        )
        self.assertEqual(response.status_code, 200)
        body = response.json()
        dishes = {row["dish"]: row for row in body["dishes"]}
        self.assertEqual(dishes["Fruit salad"]["max_portions"], 10)
        self.assertEqual(dishes["Milk tea"]["max_portions"], 0)
        self.assertTrue(all(row["to_purchase"] > 0 for row in body["purchases"]))

    def test_every_dish_lists_the_ingredients_it_uses(self) -> None:
        stock = {"Banana": 1, "Papaya": 1, "Lime": 0.25}
        response = self.client.post(
            "/api/forecast/stock-plan",
            json={"restaurant_name": "Kandy Hill Foods", "forecast_date": "2026-10-20", "estimated_customers": 200, "stock": stock},
        )
        self.assertEqual(response.status_code, 200)
        dishes = response.json()["dishes"]
        # The dish order and the other numbers stay as they were.
        self.assertEqual([row["dish"] for row in dishes], [row["dish"] for row in menu_planner.dish_availability(stock, {})])
        for row in dishes:
            self.assertEqual({use["ingredient"]: use["quantity_per_portion"] for use in row["uses"]}, menu_planner.RECIPES[row["dish"]])


class PerCustomerMethodTest(AdminClientTest):
    """forecast = average use per customer x customers."""

    def test_table_has_every_restaurant_and_ingredient(self) -> None:
        with model.USAGE_RATES_PATH.open(encoding="utf-8-sig", newline="") as handle:
            reader = csv.DictReader(handle)
            rows = list(reader)
        self.assertEqual(reader.fieldnames, ["restaurant_name", "ingredient_name", "unit", "qty_per_customer"])
        self.assertEqual(len(rows), 480)
        self.assertEqual({row["restaurant_name"] for row in rows}, set(model.RESTAURANT_DISTRICTS))
        self.assertEqual(len({row["ingredient_name"] for row in rows}), 32)
        self.assertTrue(all(float(row["qty_per_customer"]) > 0 for row in rows))
        self.assertEqual(len(model.get_table()), 480)
        self.assertEqual(model.ingredient_names(), sorted(model.ingredient_names()))

    def test_amount_is_the_rate_times_the_customers(self) -> None:
        for name, (_unit, rate) in ((n, v) for (r, n), v in model.get_table().items() if r == COLOMBO):
            self.assertAlmostEqual(model.forecast_amounts(COLOMBO, 470, [name])[name], rate * 470)

    def test_double_customers_give_double_the_amount(self) -> None:
        single, double = model.forecast_amounts(COLOMBO, 300), model.forecast_amounts(COLOMBO, 600)
        for name in single:
            self.assertAlmostEqual(double[name], 2 * single[name])
        api_single, api_double = self.amounts(customers=300), self.amounts(customers=600)
        for name in api_single:
            self.assertAlmostEqual(api_double[name], 2 * api_single[name], delta=0.011)

    def test_zero_customers_give_zero(self) -> None:
        self.assertTrue(all(value == 0 for value in model.forecast_amounts(COLOMBO, 0).values()))
        self.assertTrue(all(value == 0 for value in self.amounts(customers=0).values()))

    def test_amounts_are_never_below_zero(self) -> None:
        self.assertTrue(all(value >= 0 for value in model.forecast_amounts(COLOMBO, -5).values()))

    def test_date_weather_and_holiday_change_nothing_but_the_customers(self) -> None:
        plain = self.amounts()
        other = self.amounts(weather="Rainy", is_holiday=True, forecast_date="2026-03-02")
        self.assertEqual(plain, other)

    def test_likely_range_surrounds_the_forecast(self) -> None:
        saved = json.loads(model.METRICS_PATH.read_text(encoding="utf-8"))["range"]
        rows = self.consumption().json()["forecasts"]
        self.assertEqual(len(rows), 32)
        for row in rows:
            self.assertLessEqual(row["low_qty"], row["predicted_qty"])
            self.assertLessEqual(row["predicted_qty"], row["high_qty"])
            self.assertAlmostEqual(row["low_qty"], row["predicted_qty"] * saved["low"], delta=0.01)
            self.assertAlmostEqual(row["high_qty"], row["predicted_qty"] * saved["high"], delta=0.01)

    def test_range_is_missing_but_the_forecast_works_without_the_result_file(self) -> None:
        with mock.patch.object(model, "METRICS_PATH", Path("missing-results.json")):
            rows = self.consumption().json()["forecasts"]
        self.assertEqual(len(rows), 32)
        self.assertTrue(all(row["low_qty"] is None and row["high_qty"] is None for row in rows))

    def test_a_big_restaurant_needs_much_more_than_a_small_one(self) -> None:
        colombo, anuradhapura = self.amounts(COLOMBO, 470)["Chicken"], self.amounts(ANURADHAPURA, 114)["Chicken"]
        self.assertGreaterEqual(colombo, 3 * anuradhapura)

    def test_stock_plan_and_consumption_agree(self) -> None:
        with mock.patch("app.api.routes.forecast.model.forecast_amounts", wraps=model.forecast_amounts) as shared:
            forecast = self.amounts(COLOMBO, 470)
            plan = self.client.post(
                "/api/forecast/stock-plan",
                json={"restaurant_name": COLOMBO, "forecast_date": "2026-12-27", "estimated_customers": 470, "stock": {}},
            )
        self.assertEqual(plan.status_code, 200)
        # One shared function did both calculations, with the same restaurant and customers.
        self.assertEqual(shared.call_count, 2)
        self.assertEqual([call.args[:2] for call in shared.call_args_list], [(COLOMBO, 470)] * 2)
        needed = model.forecast_amounts(COLOMBO, 470)
        for name, value in forecast.items():
            self.assertAlmostEqual(value, needed[name], delta=0.006)
        to_buy = {row["ingredient"]: row["to_purchase"] for row in plan.json()["purchases"]}
        for name, quantity in to_buy.items():
            self.assertEqual(quantity, menu_planner.purchase_quantity(needed[name], 0.0, model.unit_for(name)))

    def test_stock_that_covers_the_need_means_nothing_to_buy(self) -> None:
        needed = model.forecast_amounts(COLOMBO, 470)
        plan = self.client.post(
            "/api/forecast/stock-plan",
            json={"restaurant_name": COLOMBO, "forecast_date": "2026-12-27", "estimated_customers": 470, "stock": {"Chicken": needed["Chicken"] + 1}},
        )
        self.assertNotIn("Chicken", {row["ingredient"] for row in plan.json()["purchases"]})

    def test_nothing_needs_the_random_forest_file(self) -> None:
        with mock.patch("joblib.load", side_effect=AssertionError("a model file was loaded")):
            self.assertEqual(self.client.get("/api/forecast/options").status_code, 200)
            self.assertEqual(self.consumption().status_code, 200)
            plan = self.client.post(
                "/api/forecast/stock-plan",
                json={"restaurant_name": COLOMBO, "forecast_date": "2026-12-27", "estimated_customers": 100, "stock": {}},
            )
            self.assertEqual(plan.status_code, 200)
        source = (Path(model.__file__).read_text(encoding="utf-8")).lower()
        self.assertNotIn("joblib", source)
        self.assertNotIn("random_forest", source)


class SafetyBufferTest(AdminClientTest):
    """The buffer is added to each need once, before the stock is taken away."""

    def plan(self, stock=None, **extra):
        body = {"restaurant_name": COLOMBO, "forecast_date": "2026-12-27", "estimated_customers": 470, "stock": stock or {}, **extra}
        return self.client.post("/api/forecast/stock-plan", json=body)

    def to_buy(self, stock=None, **extra) -> dict[str, float]:
        response = self.plan(stock, **extra)
        self.assertEqual(response.status_code, 200, response.text)
        return {row["ingredient"]: row["to_purchase"] for row in response.json()["purchases"]}

    def test_no_buffer_gives_the_same_list_as_before(self) -> None:
        stock = {"Chicken": 5, "Egg": 10}
        needed = model.forecast_amounts(COLOMBO, 470)
        expected = {name: menu_planner.purchase_quantity(value, stock.get(name, 0.0), model.unit_for(name)) for name, value in needed.items()}
        expected = {name: value for name, value in expected.items() if value > 0}
        self.assertEqual(self.to_buy(stock), expected)
        self.assertEqual(self.plan(stock, safety_buffer_percent=0).json(), self.plan(stock).json())

    def test_buffer_raises_the_need_before_the_stock_is_taken_away(self) -> None:
        need = model.forecast_amounts(COLOMBO, 470)["Chicken"]
        stock = {"Chicken": need / 2}
        bought = self.to_buy(stock, safety_buffer_percent=10)["Chicken"]
        self.assertEqual(bought, round(need * 1.1 - need / 2, 2))
        self.assertNotEqual(bought, round((need - need / 2) * 1.1, 2))

    def test_item_covered_without_the_buffer_appears_with_it(self) -> None:
        stock = {"Chicken": model.forecast_amounts(COLOMBO, 470)["Chicken"] + 0.01}
        self.assertNotIn("Chicken", self.to_buy(stock))
        self.assertIn("Chicken", self.to_buy(stock, safety_buffer_percent=10))

    def test_whole_items_are_rounded_up(self) -> None:
        need = model.forecast_amounts(COLOMBO, 470)["Egg"]
        bought = self.to_buy(safety_buffer_percent=10)["Egg"]
        self.assertEqual(bought, math.ceil(need * 1.1 - 1e-9))
        self.assertEqual(bought, int(bought))

    def test_the_dish_amounts_do_not_change(self) -> None:
        stock = {"Banana": 1, "Papaya": 1, "Lime": 0.25}
        self.assertEqual(self.plan(stock, safety_buffer_percent=50).json()["dishes"], self.plan(stock).json()["dishes"])

    def test_values_outside_0_to_50_are_refused(self) -> None:
        for value in (-1, 51, 7.5):
            self.assertEqual(self.plan(safety_buffer_percent=value).status_code, 422, value)


class MissingTableTest(AdminClientTest):
    """A missing or broken table gives the same clear 503 in every forecast endpoint."""

    def ask_everything(self) -> list[int]:
        body = {"restaurant_name": COLOMBO, "forecast_date": "2026-12-27", "estimated_customers": 100}
        return [
            self.client.get("/api/forecast/options").status_code,
            self.client.post("/api/forecast/consumption", json=body).status_code,
            self.client.post("/api/forecast/stock-plan", json={**body, "stock": {}}).status_code,
        ]

    def test_missing_table_gives_503(self) -> None:
        model.get_table.cache_clear()
        try:
            with mock.patch.object(model, "USAGE_RATES_PATH", Path("missing-usage-rates.csv")):
                self.assertEqual(self.ask_everything(), [503, 503, 503])
                self.assertIn("not found", self.client.get("/api/forecast/options").json()["detail"])
        finally:
            model.get_table.cache_clear()

    def test_broken_table_gives_503(self) -> None:
        for text in ("this,is\nnot,a table\n", "restaurant_name,ingredient_name,unit,qty_per_customer\n" + f"{COLOMBO},Egg,piece,abc\n", ""):
            with self.subTest(text=text[:30]):
                model.get_table.cache_clear()
                with tempfile.TemporaryDirectory() as folder:
                    broken = Path(folder) / "usage_rates.csv"
                    broken.write_text(text, encoding="utf-8")
                    try:
                        with mock.patch.object(model, "USAGE_RATES_PATH", broken):
                            self.assertEqual(self.ask_everything(), [503, 503, 503])
                    finally:
                        model.get_table.cache_clear()

    def test_table_that_misses_a_restaurant_gives_503(self) -> None:
        with model.USAGE_RATES_PATH.open(encoding="utf-8-sig", newline="") as handle:
            lines = handle.read().splitlines()
        model.get_table.cache_clear()
        with tempfile.TemporaryDirectory() as folder:
            short = Path(folder) / "usage_rates.csv"
            short.write_text("\n".join(line for line in lines if not line.startswith(ANURADHAPURA)) + "\n", encoding="utf-8")
            try:
                with mock.patch.object(model, "USAGE_RATES_PATH", short):
                    self.assertEqual(self.ask_everything(), [503, 503, 503])
            finally:
                model.get_table.cache_clear()


if __name__ == "__main__":
    unittest.main()
