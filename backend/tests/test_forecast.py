import csv
import math
import unittest
from datetime import date
from unittest import mock

from fastapi.testclient import TestClient

from app.api.deps import require_admin
from app.main import app
from app.ml import consumption_model as model
from app.services import menu_planner


class ConsumptionForecastTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        app.dependency_overrides[require_admin] = lambda: None
        cls.client = TestClient(app)

    @classmethod
    def tearDownClass(cls) -> None:
        app.dependency_overrides.pop(require_admin, None)

    def test_options_list_trained_categories(self) -> None:
        body = self.client.get("/api/forecast/options").json()
        self.assertIn("Kandy Hill Foods", body["restaurants"])
        self.assertEqual(len(body["ingredients"]), 32)
        units = {row["name"]: row["unit"] for row in body["ingredients"]}
        self.assertEqual(units["Lime"], "kg")

    def test_consumption_forecast_returns_one_row_per_ingredient(self) -> None:
        response = self.client.post(
            "/api/forecast/consumption",
            json={
                "restaurant_name": "Kandy Hill Foods",
                "forecast_date": "2026-10-20",
                "estimated_customers": 200,
                "weather": "Rainy",
                "ingredients": ["Nadu rice", "Egg"],
                "history": {"Egg": {"previous_day_qty": 40, "avg_7day_qty": 38}},
            },
        )
        self.assertEqual(response.status_code, 200)
        forecasts = response.json()["forecasts"]
        self.assertEqual([row["ingredient"] for row in forecasts], ["Nadu rice", "Egg"])
        self.assertTrue(all(row["predicted_qty"] >= 0 for row in forecasts))

    def test_unknown_restaurant_is_rejected(self) -> None:
        response = self.client.post(
            "/api/forecast/consumption",
            json={"restaurant_name": "Nope", "forecast_date": "2026-10-20", "estimated_customers": 10},
        )
        self.assertEqual(response.status_code, 422)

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


class TypicalUseFillTest(unittest.TestCase):
    """Empty "yesterday" and "7-day average" fields use the typical amounts of that restaurant."""

    COLOMBO = "Colombo City Restaurant"
    ANURADHAPURA = "Anuradhapura Rest House"
    DAY = date(2026, 12, 27)

    @classmethod
    def setUpClass(cls) -> None:
        app.dependency_overrides[require_admin] = lambda: None
        cls.client = TestClient(app)

    @classmethod
    def tearDownClass(cls) -> None:
        app.dependency_overrides.pop(require_admin, None)

    def features(self, restaurant=COLOMBO, customers=470, previous_day=None, avg_7day=None, ingredients=("Chicken", "Egg")):
        return model.build_features(
            restaurant=restaurant,
            forecast_date=self.DAY,
            customers=customers,
            weather="Sunny",
            is_holiday=False,
            ingredients=list(ingredients),
            previous_day=previous_day or {},
            avg_7day=avg_7day or {},
        )

    def test_table_has_every_restaurant_and_ingredient(self) -> None:
        with model.TYPICAL_USE_PATH.open(encoding="utf-8-sig", newline="") as handle:
            rows = list(csv.DictReader(handle))
        self.assertEqual(len(rows), 480)
        self.assertEqual(list(rows[0]), ["restaurant_name", "ingredient_name", "unit", "typical_daily_qty"])
        self.assertEqual({row["restaurant_name"] for row in rows}, set(model.RESTAURANT_DISTRICTS))
        self.assertEqual({row["ingredient_name"] for row in rows}, set(model.ingredient_names()))
        self.assertTrue(all(row["unit"] == model.unit_for(row["ingredient_name"]) for row in rows))
        self.assertEqual(len(model.typical_use_table()), 480)

    def test_empty_fields_use_the_typical_amount_of_that_restaurant(self) -> None:
        colombo = self.features(self.COLOMBO).set_index("ingredient_name")
        anuradhapura = self.features(self.ANURADHAPURA).set_index("ingredient_name")
        self.assertAlmostEqual(colombo.loc["Chicken", "previous_day_consumed_qty"], model.typical_use(self.COLOMBO, "Chicken"))
        self.assertAlmostEqual(colombo.loc["Chicken", "previous_7day_avg_consumed_qty"], 21.105)
        self.assertAlmostEqual(
            anuradhapura.loc["Chicken", "previous_day_consumed_qty"], model.typical_use(self.ANURADHAPURA, "Chicken")
        )
        self.assertNotEqual(
            colombo.loc["Chicken", "previous_day_consumed_qty"], anuradhapura.loc["Chicken", "previous_day_consumed_qty"]
        )

    def test_typed_number_and_typed_zero_are_kept(self) -> None:
        frame = self.features(previous_day={"Chicken": 12.5, "Egg": 0}, avg_7day={"Chicken": 0}).set_index("ingredient_name")
        self.assertEqual(frame.loc["Chicken", "previous_day_consumed_qty"], 12.5)
        self.assertEqual(frame.loc["Egg", "previous_day_consumed_qty"], 0)
        self.assertEqual(frame.loc["Chicken", "previous_7day_avg_consumed_qty"], 0)

    def test_typing_one_field_does_not_change_the_other(self) -> None:
        typical = self.features().set_index("ingredient_name")
        frame = self.features(avg_7day={"Chicken": 30}).set_index("ingredient_name")
        self.assertEqual(frame.loc["Chicken", "previous_7day_avg_consumed_qty"], 30)
        self.assertEqual(
            frame.loc["Chicken", "previous_day_consumed_qty"], typical.loc["Chicken", "previous_day_consumed_qty"]
        )
        # The other ingredient is untouched too.
        self.assertEqual(
            frame.loc["Egg", "previous_7day_avg_consumed_qty"], typical.loc["Egg", "previous_7day_avg_consumed_qty"]
        )

    def test_missing_table_keeps_the_old_behaviour(self) -> None:
        model.typical_use_table.cache_clear()
        try:
            with mock.patch.object(model, "TYPICAL_USE_PATH", model.TYPICAL_USE_PATH.with_name("missing.csv")):
                with self.assertLogs(model.logger, level="WARNING"):
                    frame = self.features()
            self.assertTrue(frame["previous_day_consumed_qty"].map(math.isnan).all())
        finally:
            model.typical_use_table.cache_clear()

    def chicken(self, restaurant: str, customers: int) -> float:
        features = self.features(restaurant, customers, ingredients=("Chicken",))
        return model.predict_consumption(features)[0]

    def test_empty_history_still_separates_big_and_small_restaurants(self) -> None:
        colombo = self.chicken(self.COLOMBO, 470)
        anuradhapura = self.chicken(self.ANURADHAPURA, 114)
        self.assertGreater(colombo, 3 * anuradhapura)

    def test_stock_plan_gets_the_same_filled_values(self) -> None:
        seen = []
        real_predict = model.predict_consumption

        def capture(features):
            seen.append(features)
            return real_predict(features)

        with mock.patch("app.api.routes.forecast.model.predict_consumption", side_effect=capture):
            response = self.client.post(
                "/api/forecast/stock-plan",
                json={"restaurant_name": self.COLOMBO, "forecast_date": "2026-12-27", "estimated_customers": 470, "stock": {}},
            )
        self.assertEqual(response.status_code, 200)
        expected = self.features(ingredients=model.ingredient_names())
        self.assertTrue(seen[0].equals(expected))

    def test_typical_use_endpoint(self) -> None:
        response = self.client.get("/api/forecast/typical-use", params={"restaurant_name": self.COLOMBO})
        self.assertEqual(response.status_code, 200)
        items = {row["ingredient"]: row for row in response.json()["items"]}
        self.assertEqual(len(items), 32)
        self.assertEqual(items["Chicken"], {"ingredient": "Chicken", "unit": "kg", "typical_daily_qty": 21.105})
        self.assertEqual(items["Bread"]["unit"], "loaf_450g")
        unknown = self.client.get("/api/forecast/typical-use", params={"restaurant_name": "Nope"})
        self.assertEqual(unknown.status_code, 422)


if __name__ == "__main__":
    unittest.main()
