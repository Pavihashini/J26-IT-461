import json
import tempfile
import unittest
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
from app.ml import customer_model
from app.models.user import ROLE_ADMIN, User

URL = "/api/forecast/customers"
EXAMPLES = [
    # restaurant, date, weather, holiday, expected (1 more or less is fine)
    ("Anuradhapura Rest House", "2026-12-26", "Sunny", False, 114),
    ("Anuradhapura Rest House", "2026-12-28", "Sunny", False, 85),
    ("Anuradhapura Rest House", "2026-12-28", "Rainy", False, 77),
    ("Colombo City Restaurant", "2026-12-26", "Sunny", False, 467),
    ("Colombo City Restaurant", "2027-01-01", "Sunny", True, 466),
]


class CustomerSuggestionTest(unittest.TestCase):
    """Uses the saved Ridge model only. No database data is read or written."""

    @classmethod
    def setUpClass(cls) -> None:
        app.dependency_overrides[require_admin] = lambda: None
        cls.client = TestClient(app)

    @classmethod
    def tearDownClass(cls) -> None:
        app.dependency_overrides.pop(require_admin, None)

    def ask(self, restaurant, day, weather=None, holiday=None):
        params = {"restaurant_name": restaurant, "forecast_date": day}
        if weather is not None:
            params["weather"] = weather
        if holiday is not None:
            params["is_holiday"] = str(holiday).lower()
        return self.client.get(URL, params=params)

    def test_examples_match_the_trained_model(self) -> None:
        for restaurant, day, weather, holiday, expected in EXAMPLES:
            with self.subTest(restaurant=restaurant, day=day, weather=weather, holiday=holiday):
                response = self.ask(restaurant, day, weather, holiday)
                self.assertEqual(response.status_code, 200, response.text)
                self.assertAlmostEqual(response.json()["customers"], expected, delta=1)

    def test_response_fields(self) -> None:
        body = self.ask("Anuradhapura Rest House", "2026-12-26").json()  # weather and holiday use their defaults
        self.assertEqual(body["day_of_week"], "Saturday")
        self.assertEqual(body["model"], "Ridge Regression")
        self.assertEqual(body["customers"], 114)
        self.assertIsInstance(body["customers"], int)
        self.assertGreater(body["average_error_percent"], 0)
        self.assertEqual(body["warning"], "Based on Kalpana's Hotel menu data. Daily figures are estimates, not recorded sales. Results do not prove real-world accuracy.")

    def test_average_error_is_window_a_from_the_saved_results(self) -> None:
        saved = json.loads(customer_model.METRICS_PATH.read_text(encoding="utf-8"))
        expected = round(saved["windows"]["A"]["ridge"]["mape_percent"], 1)
        self.assertEqual(self.ask("Kandy Hill Foods", "2026-11-02").json()["average_error_percent"], expected)

    def test_unknown_restaurant_is_rejected(self) -> None:
        self.assertEqual(self.ask("Nope", "2026-12-26").status_code, 422)

    def test_unknown_weather_is_rejected(self) -> None:
        self.assertEqual(self.ask("Kandy Hill Foods", "2026-12-26", "Snowy").status_code, 422)

    def test_missing_date_is_rejected(self) -> None:
        self.assertEqual(self.client.get(URL, params={"restaurant_name": "Kandy Hill Foods"}).status_code, 422)

    def test_missing_model_file_gives_503_with_a_clear_message(self) -> None:
        customer_model.reset_model_cache()
        try:
            with tempfile.TemporaryDirectory() as folder, mock.patch.object(customer_model, "MODEL_PATH", Path(folder) / "none.joblib"):
                response = self.ask("Kandy Hill Foods", "2026-12-26")
            self.assertEqual(response.status_code, 503)
            self.assertIn("customer prediction model file is missing", response.json()["detail"])
        finally:
            customer_model.reset_model_cache()

    def test_unreadable_model_file_gives_503(self) -> None:
        customer_model.reset_model_cache()
        try:
            with tempfile.TemporaryDirectory() as folder:
                broken = Path(folder) / "broken.joblib"
                broken.write_bytes(b"not a model")
                with mock.patch.object(customer_model, "MODEL_PATH", broken):
                    response = self.ask("Kandy Hill Foods", "2026-12-26")
            self.assertEqual(response.status_code, 503)
        finally:
            customer_model.reset_model_cache()

    def test_works_without_the_usage_table(self) -> None:
        from app.ml import consumption_model

        consumption_model.get_table.cache_clear()
        with mock.patch.object(consumption_model, "USAGE_RATES_PATH", Path("missing-usage-rates.csv")):
            self.assertEqual(self.ask("Anuradhapura Rest House", "2026-12-26").status_code, 200)
        consumption_model.get_table.cache_clear()


class CustomerSuggestionAccessTest(unittest.TestCase):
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
        self.params = {"restaurant_name": "Anuradhapura Rest House", "forecast_date": "2026-12-26"}

    def tearDown(self) -> None:
        app.dependency_overrides.clear()

    def test_no_login_is_rejected(self) -> None:
        self.assertEqual(self.client.get(URL, params=self.params).status_code, 401)

    def test_normal_user_is_not_allowed(self) -> None:
        token = self.client.post("/api/auth/register", json={"full_name": "Kamal Perera", "email": "kamal@example.com", "password": "secret-pass-1"}).json()["access_token"]
        response = self.client.get(URL, params=self.params, headers={"Authorization": f"Bearer {token}"})
        self.assertEqual(response.status_code, 403)

    def test_admin_is_allowed(self) -> None:
        with self.session_factory() as db:
            db.add(User(full_name="Admin", email="admin@example.com", password_hash=hash_password("admin-pass-1"), role=ROLE_ADMIN))
            db.commit()
        token = self.client.post("/api/auth/login", json={"email": "admin@example.com", "password": "admin-pass-1"}).json()["access_token"]
        response = self.client.get(URL, params=self.params, headers={"Authorization": f"Bearer {token}"})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["customers"], 114)


if __name__ == "__main__":
    unittest.main()
