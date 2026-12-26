import unittest

from fastapi.testclient import TestClient

from app.api.deps import require_admin
from app.main import app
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


if __name__ == "__main__":
    unittest.main()
