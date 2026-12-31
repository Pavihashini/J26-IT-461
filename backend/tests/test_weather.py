import unittest
from unittest import mock

import requests
from fastapi.testclient import TestClient

from app.api.deps import require_admin
from app.main import app
from app.ml import consumption_model
from app.services import weather

COLOMBO = "Colombo City Restaurant"


def answer(days):
    """A fake Open-Meteo answer from (date, rain, cloud) rows."""
    response = mock.Mock()
    response.raise_for_status.return_value = None
    response.json.return_value = {"daily": {
        "time": [row[0] for row in days],
        "precipitation_sum": [row[1] for row in days],
        "cloud_cover_mean": [row[2] for row in days],
    }}
    return response


DAYS = [("2026-12-29", 0.0, 20), ("2026-12-30", 0.4, 90), ("2026-12-31", 12.0, 20), ("2027-01-01", None, None)]


class WeatherTest(unittest.TestCase):
    def setUp(self) -> None:
        weather.reset_cache()
        self.addCleanup(weather.reset_cache)
        app.dependency_overrides[require_admin] = lambda: None
        self.addCleanup(app.dependency_overrides.pop, require_admin, None)
        self.client = TestClient(app)

    def ask(self, name=COLOMBO):
        return self.client.get("/api/forecast/weather", params={"restaurant_name": name})

    def test_rules(self) -> None:
        self.assertEqual(weather.category(2.5, 0), "Rainy")
        self.assertEqual(weather.category(2.4, 62), "Sunny")
        self.assertEqual(weather.category(0, 62.5), "Cloudy")

    def test_every_restaurant_has_a_place_in_sri_lanka(self) -> None:
        self.assertEqual(set(weather.COORDINATES), set(consumption_model.RESTAURANT_DISTRICTS))
        for latitude, longitude in weather.COORDINATES.values():
            self.assertTrue(5.9 < latitude < 9.9 and 79.6 < longitude < 81.9)

    def test_answer_and_empty_days(self) -> None:
        with mock.patch.object(weather.requests, "get", return_value=answer(DAYS)):
            body = self.ask().json()
        self.assertEqual([day["weather"] for day in body["days"]], ["Sunny", "Cloudy", "Rainy"])
        self.assertEqual(body["district"], "Colombo")

    def test_asks_once_an_hour_and_per_restaurant(self) -> None:
        with mock.patch.object(weather.requests, "get", return_value=answer(DAYS)) as get:
            self.ask()
            self.ask()
            self.assertEqual(get.call_count, 1)
            self.ask("Kandy Hill Foods")
            self.assertEqual(get.call_count, 2)

    def test_failure_uses_a_recent_answer_else_503(self) -> None:
        down = mock.patch.object(weather.requests, "get", side_effect=requests.ConnectionError)
        with down:
            self.assertEqual(self.ask().status_code, 503)
        with mock.patch.object(weather.time, "monotonic", return_value=1000.0), mock.patch.object(weather.requests, "get", return_value=answer(DAYS)):
            self.ask()
        with down, mock.patch.object(weather.time, "monotonic", return_value=1000.0 + 2 * 3600):
            self.assertEqual(self.ask().status_code, 200)
        with down, mock.patch.object(weather.time, "monotonic", return_value=1000.0 + 7 * 3600):
            self.assertEqual(self.ask().status_code, 503)

    def test_broken_answer_is_503(self) -> None:
        broken = mock.Mock()
        broken.json.return_value = {"error": True, "reason": "x"}
        with mock.patch.object(weather.requests, "get", return_value=broken):
            self.assertEqual(self.ask().status_code, 503)

    def test_unknown_restaurant_and_no_login(self) -> None:
        self.assertEqual(self.ask("Nowhere").status_code, 422)
        app.dependency_overrides.pop(require_admin, None)
        self.assertIn(self.ask().status_code, (401, 403))

    def test_dishes_with_one_weather_per_day(self) -> None:
        def dishes(**extra):
            return self.client.get("/api/forecast/dishes", params={"restaurant_name": COLOMBO, "start_date": "2026-12-27", "days": 2, **extra})

        mixed = dishes(daily_weather="Sunny,Rainy").json()["days"]
        self.assertEqual(mixed[0], dishes(weather="Sunny").json()["days"][0])
        self.assertEqual(mixed[1], dishes(weather="Rainy").json()["days"][1])
        self.assertEqual(dishes(daily_weather="Sunny").status_code, 422)
        self.assertEqual(dishes(daily_weather="Sunny,Snow").status_code, 422)
