import json
import tempfile
import unittest
from datetime import date, timedelta
from pathlib import Path
from unittest import mock

from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.api.deps import require_admin
from app.core.security import hash_password
from app.db.base import Base
from app.db.session import get_db
from app.main import app
from app.ml import dish_model
from app.models.user import ROLE_ADMIN, User

COLOMBO = "Colombo City Restaurant"
ANURADHAPURA = "Anuradhapura Rest House"
SUNDAY = "2026-12-27"
GROUPS = ["Beverage servings", "Fried rice portions", "Kottu/roti portions", "Rice and curry portions", "Short eats portions"]


class DishApiTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        app.dependency_overrides[require_admin] = lambda: None
        cls.client = TestClient(app)

    @classmethod
    def tearDownClass(cls) -> None:
        app.dependency_overrides.pop(require_admin, None)

    def ask(self, restaurant=COLOMBO, start=SUNDAY, weather="Sunny", holiday=None, days=7):
        params = {"restaurant_name": restaurant, "start_date": start, "weather": weather, "days": days}
        if holiday:
            params["holiday_date"] = holiday
        return self.client.get("/api/forecast/dishes", params=params)

    def days(self, **kwargs) -> list[dict]:
        response = self.ask(**kwargs)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()["days"]

    @staticmethod
    def orders(day: dict) -> int:
        return sum(dish["expected"] for dish in day["dishes"])

    @staticmethod
    def prepare(day: dict) -> int:
        return sum(dish["suggested"] for dish in day["dishes"])


class DishShapeTest(DishApiTest):
    def test_five_groups_and_eighteen_dishes_for_each_day(self) -> None:
        days = self.days()
        self.assertEqual([day["date"] for day in days], [(date(2026, 12, 27) + timedelta(days=n)).isoformat() for n in range(7)])
        self.assertEqual(days[0]["weekday"], "Sunday")
        for day in days:
            self.assertEqual(sorted(group["name"] for group in day["groups"]), GROUPS)
            self.assertEqual(len(day["dishes"]), 18)
            self.assertEqual(set(day["effects"]), {"weekday", "weather", "holiday", "season"})

    def test_dish_ids_are_the_ids_of_the_page(self) -> None:
        menu = (Path(__file__).resolve().parents[2] / "frontend" / "src" / "data" / "restaurantMenu.js").read_text(encoding="utf-8")
        ids = {dish["id"] for dish in self.days()[0]["dishes"]}
        self.assertEqual(len(ids), 18)
        for dish_id in ids:
            self.assertIn(f"id: '{dish_id}'", menu)

    def test_days_can_be_one_to_fourteen(self) -> None:
        self.assertEqual(len(self.days(days=1)), 1)
        self.assertEqual(len(self.days(days=14)), 14)
        self.assertEqual(self.ask(days=0).status_code, 422)
        self.assertEqual(self.ask(days=15).status_code, 422)

    def test_the_answer_carries_the_saved_results_and_the_buffer(self) -> None:
        body = self.ask().json()
        self.assertEqual(body["metrics"], json.loads(dish_model.METRICS_PATH.read_text(encoding="utf-8")))
        self.assertEqual(body["suggested_buffer_percent"], dish_model.SUGGESTED_BUFFER_PERCENT)
        self.assertEqual(body["shares_note"], json.loads(dish_model.SHARES_PATH.read_text(encoding="utf-8"))["note"])

    def test_only_rice_and_curry_and_drinks_are_not_split(self) -> None:
        split = {group["name"]: group["split"] for group in self.days()[0]["groups"]}
        self.assertEqual({name for name, value in split.items() if not value}, {"Rice and curry portions", "Beverage servings"})


class DishNumbersTest(DishApiTest):
    def test_dishes_add_up_to_their_group(self) -> None:
        for day in self.days(days=14):
            predicted = {group["name"]: group["predicted"] for group in day["groups"]}
            for group in ("Kottu/roti portions", "Fried rice portions", "Short eats portions"):
                total = sum(d["expected"] for d in day["dishes"] if d["group"] == group and d["in_data"])
                self.assertEqual(total, predicted[group], (day["date"], group))
            # The biryanis are estimated from the fried rice forecast and add up to their own rounded total.
            biryani = [d for d in day["dishes"] if not d["in_data"]]
            self.assertEqual(len(biryani), 4)
            self.assertTrue(all(d["group"] == "Fried rice portions" for d in biryani))
            exact = dish_model.group_forecast(COLOMBO, date.fromisoformat(day["date"]), "Sunny", False)["Fried rice portions"]
            share = sum(info["share"] for info in dish_model.get_shares()["dishes"].values() if not info["in_data"])
            self.assertEqual(sum(d["expected"] for d in biryani), dish_model.predicted(exact * share))

    def test_low_is_not_above_the_forecast_and_high_is_not_below(self) -> None:
        for day in self.days(days=14):
            for group in day["groups"]:
                self.assertGreaterEqual(group["low"], 0)
                self.assertLessEqual(group["low"], group["predicted"])
                self.assertLessEqual(group["predicted"], group["high"])

    def test_suggested_is_never_below_expected(self) -> None:
        for day in self.days(days=14):
            for dish in day["dishes"]:
                self.assertGreaterEqual(dish["suggested"], dish["expected"])

    def test_suggested_uses_the_buffer_from_one_place(self) -> None:
        exact = dish_model.group_forecast(COLOMBO, date(2026, 12, 27), "Sunny", False)
        shares = dish_model.get_shares()["dishes"]
        for dish in self.days(days=1)[0]["dishes"]:
            wanted = exact[dish["group"]] * shares[dish["id"]]["share"] * (1 + dish_model.SUGGESTED_BUFFER_PERCENT / 100)
            self.assertGreaterEqual(dish["suggested"], wanted - 1e-6)
            self.assertLess(dish["suggested"], max(dish["expected"], wanted) + 1)

    def test_other_restaurant_weather_weekday_and_holiday_change_the_numbers(self) -> None:
        base = self.days(days=1)[0]
        self.assertNotEqual(self.orders(self.days(restaurant=ANURADHAPURA, days=1)[0]), self.orders(base))
        self.assertNotEqual(self.orders(self.days(weather="Rainy", days=1)[0]), self.orders(base))
        self.assertNotEqual(self.orders(self.days(start="2026-12-28", days=1)[0]), self.orders(base))
        self.assertNotEqual(self.orders(self.days(holiday=SUNDAY, days=1)[0]), self.orders(base))

    def test_holiday_counts_only_on_its_day(self) -> None:
        plain, holiday = self.days(), self.days(holiday="2026-12-29")
        for first, second in zip(plain, holiday):
            if first["date"] == "2026-12-29":
                self.assertGreater(self.orders(second), self.orders(first))
                self.assertGreater(second["effects"]["holiday"], 1)
            else:
                self.assertEqual(first, second)
                self.assertEqual(second["effects"]["holiday"], 1)

    def several(self, value, **extra):
        return self.client.get("/api/forecast/dishes", params={"restaurant_name": COLOMBO, "start_date": "2027-04-12", "holiday_dates": value, **extra})

    def test_several_holiday_dates_in_one_request(self) -> None:
        plain = self.days(start="2027-04-12")
        response = self.several("2027-04-13,2027-04-14")
        self.assertEqual(response.status_code, 200, response.text)
        for first, second in zip(plain, response.json()["days"]):
            if second["date"] in ("2027-04-13", "2027-04-14"):
                self.assertGreater(second["effects"]["holiday"], 1)
                self.assertGreater(self.orders(second), self.orders(first))
            else:
                self.assertEqual(first, second)

    def test_holiday_dates_replace_holiday_date(self) -> None:
        response = self.several("", holiday_date="2027-04-13")
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["days"], self.days(start="2027-04-12"))
        self.assertIsNone(response.json()["holiday_date"])

    def test_wrong_holiday_date_is_rejected(self) -> None:
        for value in ("tomorrow", "2027-04-31", "2027-04-13,", "2027-04-13,x"):
            self.assertEqual(self.several(value).status_code, 422, value)

    def test_weather_counts_for_every_day(self) -> None:
        sunny, rainy = self.days(), self.days(weather="Rainy")
        self.assertTrue(all(self.orders(a) > self.orders(b) for a, b in zip(sunny, rainy)))

    def test_effects_multiply_into_the_forecast(self) -> None:
        day = self.days(days=1)[0]
        factor = day["effects"]["weekday"] * day["effects"]["weather"] * day["effects"]["holiday"] * day["effects"]["season"]
        base = dish_model.get_model()["base"][COLOMBO]
        for group in day["groups"]:
            self.assertAlmostEqual(group["predicted"], base[group["name"]] * factor, delta=0.6)

    def test_the_agreed_numbers(self) -> None:
        sunday = self.days()[0]
        groups = {group["name"]: group for group in sunday["groups"]}
        self.assertEqual([groups[name]["predicted"] for name in GROUPS], [306, 94, 61, 247, 47])
        self.assertEqual((groups["Fried rice portions"]["low"], groups["Fried rice portions"]["high"]), (79, 109))
        self.assertEqual((self.orders(sunday), self.prepare(sunday)), (274, 304))
        chicken = next(dish for dish in sunday["dishes"] if dish["id"] == "chicken-fried-rice")
        self.assertEqual((chicken["expected"], chicken["suggested"]), (36, 39))
        self.assertEqual([self.orders(day) for day in self.days()], [274, 202, 230, 231, 233, 229, 272])
        rainy = self.days(weather="Rainy", days=1)[0]
        self.assertEqual((self.orders(rainy), self.prepare(rainy)), (247, 275))
        holiday = self.days(holiday=SUNDAY)
        self.assertEqual((self.orders(holiday[0]), self.prepare(holiday[0])), (325, 361))
        self.assertEqual([self.orders(day) for day in holiday[1:]], [202, 230, 231, 233, 229, 272])
        small = self.days(restaurant=ANURADHAPURA, days=1)[0]
        self.assertEqual((self.orders(small), self.prepare(small)), (64, 80))
        self.assertEqual(next(g["predicted"] for g in small["groups"] if g["name"] == "Fried rice portions"), 22)


class WholePortionsTest(unittest.TestCase):
    def test_remainders_go_to_the_largest_and_ties_to_the_id(self) -> None:
        self.assertEqual(dish_model._whole({"a": 1.5, "b": 1.5, "c": 1.0}), {"a": 2, "b": 1, "c": 1})
        self.assertEqual(dish_model._whole({"b": 2.4, "a": 2.4, "c": 0.2}), {"a": 3, "b": 2, "c": 0})
        self.assertEqual(sum(dish_model._whole({"x": 0.4, "y": 0.4, "z": 0.4}).values()), 1)

    def test_zero_forecast_gives_zero_orders(self) -> None:
        self.assertEqual(dish_model._whole({"a": 0.0, "b": 0.0}), {"a": 0, "b": 0})


class DishAccessAndFileTest(DishApiTest):
    def test_unknown_restaurant_and_weather_are_rejected(self) -> None:
        self.assertEqual(self.ask(restaurant="Nope").status_code, 422)
        self.assertEqual(self.ask(weather="Snowy").status_code, 422)

    def test_start_date_is_needed(self) -> None:
        response = self.client.get("/api/forecast/dishes", params={"restaurant_name": COLOMBO})
        self.assertEqual(response.status_code, 422)

    def test_missing_model_file_gives_503(self) -> None:
        dish_model.get_model.cache_clear()
        dish_model.get_shares.cache_clear()
        try:
            with mock.patch.object(dish_model, "MODEL_PATH", Path("missing-dish-model.json")):
                response = self.ask()
            self.assertEqual(response.status_code, 503)
            self.assertIn("not found", response.json()["detail"])
        finally:
            dish_model.get_model.cache_clear()
            dish_model.get_shares.cache_clear()

    def test_missing_or_broken_shares_file_gives_503(self) -> None:
        for text in (None, "not json", json.dumps({"dishes": {"x": {"group": "Nope", "share": 1, "in_data": True}}, "not_split": []})):
            with self.subTest(text=str(text)[:20]):
                dish_model.get_shares.cache_clear()
                with tempfile.TemporaryDirectory() as folder:
                    path = Path(folder) / "dish_shares.json"
                    if text is not None:
                        path.write_text(text, encoding="utf-8")
                    try:
                        with mock.patch.object(dish_model, "SHARES_PATH", path):
                            self.assertEqual(self.ask().status_code, 503)
                    finally:
                        dish_model.get_shares.cache_clear()

    def test_broken_model_file_gives_503(self) -> None:
        good = json.loads(dish_model.MODEL_PATH.read_text(encoding="utf-8"))
        bad = [{}, {**good, "base": {}}, {**good, "weekday": {"Monday": 0.1}}, {k: v for k, v in good.items() if k != "range"}]
        for model in bad:
            with self.subTest(keys=sorted(model)[:3]):
                dish_model.get_model.cache_clear()
                dish_model.get_shares.cache_clear()
                with tempfile.TemporaryDirectory() as folder:
                    path = Path(folder) / "dish_model.json"
                    path.write_text(json.dumps(model), encoding="utf-8")
                    try:
                        with mock.patch.object(dish_model, "MODEL_PATH", path):
                            self.assertEqual(self.ask().status_code, 503)
                    finally:
                        dish_model.get_model.cache_clear()
                        dish_model.get_shares.cache_clear()

    def test_missing_metrics_file_gives_null_metrics(self) -> None:
        with mock.patch.object(dish_model, "METRICS_PATH", Path("missing-dish-metrics.json")):
            response = self.ask()
        self.assertEqual(response.status_code, 200)
        self.assertIsNone(response.json()["metrics"])


class DishAdminOnlyTest(unittest.TestCase):
    """Login checks on an in-memory SQLite database, never the real one."""

    def setUp(self) -> None:
        engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
        Base.metadata.create_all(engine)
        self.session_factory = sessionmaker(bind=engine, expire_on_commit=False)

        def override_db():
            with self.session_factory() as db:
                yield db

        app.dependency_overrides[get_db] = override_db
        self.client = TestClient(app)
        self.params = {"restaurant_name": COLOMBO, "start_date": SUNDAY}

    def tearDown(self) -> None:
        app.dependency_overrides.clear()

    def test_no_login_is_rejected(self) -> None:
        self.assertEqual(self.client.get("/api/forecast/dishes", params=self.params).status_code, 401)

    def test_normal_user_is_not_allowed(self) -> None:
        token = self.client.post("/api/auth/register", json={"full_name": "Kamal Perera", "email": "kamal@example.com", "password": "secret-pass-1"}).json()["access_token"]
        response = self.client.get("/api/forecast/dishes", params=self.params, headers={"Authorization": f"Bearer {token}"})
        self.assertEqual(response.status_code, 403)

    def test_admin_is_allowed(self) -> None:
        with self.session_factory() as db:
            db.add(User(full_name="Admin", email="admin@example.com", password_hash=hash_password("admin-pass-1"), role=ROLE_ADMIN))
            db.commit()
        token = self.client.post("/api/auth/login", json={"email": "admin@example.com", "password": "admin-pass-1"}).json()["access_token"]
        response = self.client.get("/api/forecast/dishes", params=self.params, headers={"Authorization": f"Bearer {token}"})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(response.json()["days"]), 7)


if __name__ == "__main__":
    unittest.main()
