import unittest
from datetime import date, timedelta
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.security import hash_password
from app.db.base import Base
from app.db.session import get_db
from app.main import app
from app.ml import waste_risk_model as wm
from app.models.inventory import Restaurant
from app.models.user import ROLE_ADMIN, ROLE_USER, User

MONDAY = date(2026, 6, 8)  # today plus 3 days has no Saturday or Sunday
PASSWORD_HASH = hash_password("password-1")  # hashed once; hashing is deliberately slow


def batch(batch_id: int, remaining: float, days_left: int, *, received: float | None = None, age: int = 0, unused: float = 0) -> dict:
    return {
        "id": batch_id,
        "quantity_received": remaining if received is None else received,
        "quantity_remaining": remaining,
        "received_date": MONDAY - timedelta(days=age),
        "expiry_date": MONDAY + timedelta(days=days_left),
        "unused_at_expiry": unused,
    }


def item(batches: list[dict], weekly: float = 14, waste: float = 0) -> dict:
    return {"id": 1, "expected_weekly_usage": weekly, "waste_last_30_days": waste, "batches": batches}


class FeatureTest(unittest.TestCase):
    def test_feature_values(self) -> None:
        rows = wm.build_features(
            item(
                [
                    batch(1, 3, -1, received=5, age=6, unused=3),  # expired: not counted as earlier stock
                    batch(2, 4, 2, received=8, age=3, unused=0),
                    batch(3, 10, 6, received=20, age=1, unused=4),
                ],
                waste=15,
            ),
            MONDAY,
        )
        self.assertEqual([row["reason"] for row in rows], ["expired", None, None])
        self.assertEqual(list(rows[2]["features"]), wm.FEATURE_COLUMNS)
        expected = {
            "days_to_expiry": 6,
            "batch_age_days": 1,
            "remaining_share": 0.5,
            "days_of_cover": 5.0,  # 10 / (14 / 7)
            "cover_ahead_days": 2.0,  # batch 2 only
            "projected_unused_share": 0.4,
            "recent_waste_share": 0.25,  # 15 / (2 x 30)
            "weekend_days_left": 2,  # Saturday 13 and Sunday 14 June
        }
        for name, value in expected.items():
            self.assertAlmostEqual(rows[2]["features"][name], value, msg=name)
        self.assertEqual(rows[1]["features"]["cover_ahead_days"], 0)

    def test_recent_waste_share_is_capped_and_weekend_includes_both_ends(self) -> None:
        saturday = MONDAY + timedelta(days=5)
        only = {**batch(1, 4, 0), "expiry_date": saturday + timedelta(days=1), "received_date": saturday}
        features = wm.build_features(item([only], waste=1000), saturday)[0]["features"]
        self.assertEqual(features["recent_waste_share"], 1.0)
        self.assertEqual(features["weekend_days_left"], 2)

    def test_batch_without_a_date_is_not_scored_and_is_not_ahead_of_others(self) -> None:
        undated = {**batch(1, 9, 0), "expiry_date": None, "unused_at_expiry": None}
        rows = wm.build_features(item([undated, batch(2, 4, 3)]), MONDAY)
        self.assertEqual([row["reason"] for row in rows], ["no expiry date", None])
        self.assertEqual(rows[1]["features"]["cover_ahead_days"], 0)

    def test_batches_that_cannot_be_scored(self) -> None:
        rows = wm.build_features(item([batch(1, 0, 2, received=5), batch(2, 4, -1), batch(3, 4, 8), batch(4, 4, 7), batch(5, 4, 0)]), MONDAY)
        self.assertEqual([row["reason"] for row in rows], ["no stock", "expired", "more than 7 days left", None, None])
        self.assertEqual([row["features"] is None for row in rows], [True, True, True, False, False])
        self.assertEqual(wm.build_features(item([batch(6, 4, 2)], weekly=0), MONDAY)[0]["reason"], "no expected use")


class SavedModelTest(unittest.TestCase):
    def setUp(self) -> None:
        wm.reset_model_cache()

    def test_examples(self) -> None:
        for quantity, days_left, chance in ((18, 1, 0.91), (8, 3, 0.55), (3, 3, 0.01)):
            daily = 2
            unused = max(0, quantity - daily * days_left)
            result = wm.assess([item([batch(1, quantity, days_left, unused=unused)])], MONDAY)["batches"][0]
            self.assertAlmostEqual(result["probability"], chance, delta=0.03, msg=f"{quantity} kg, {days_left} days")
            self.assertEqual(result["alert"], chance > 0.406)

    def test_unscored_batch_has_no_probability_and_no_alert(self) -> None:
        result = wm.assess([item([batch(1, 4, -1)])], MONDAY)["batches"][0]
        self.assertEqual((result["probability"], result["alert"], result["reason"]), (None, False, "expired"))


class ExplanationTest(unittest.TestCase):
    ITEMS = [item([batch(1, 18, 1, unused=16), batch(2, 3, 3, unused=0), batch(3, 4, -1), batch(4, 9, 6, received=20, age=4, unused=5)], waste=6)]

    def setUp(self) -> None:
        wm.reset_model_cache()

    def tearDown(self) -> None:
        wm.reset_model_cache()

    def test_base_plus_effects_is_the_chance(self) -> None:
        rows = wm.assess(self.ITEMS, MONDAY, with_reasons=True)["batches"]
        self.assertIsNone(rows[2]["explanation"])  # expired: no chance, so no reasons
        for row in (rows[0], rows[1], rows[3]):
            explanation = row["explanation"]
            self.assertEqual([part["feature"] for part in explanation["effects"]], wm.FEATURE_COLUMNS)
            self.assertAlmostEqual(explanation["base"] + sum(part["effect"] for part in explanation["effects"]), row["probability"], places=6)
        self.assertEqual(rows[0]["explanation"]["effects"][0]["value"], 1)  # days_to_expiry

    def test_large_unused_share_raises_the_chance(self) -> None:
        effects = {part["feature"]: part["effect"] for part in wm.assess(self.ITEMS, MONDAY, with_reasons=True)["batches"][0]["explanation"]["effects"]}
        self.assertEqual(max(effects, key=effects.get), "projected_unused_share")

    def test_reasons_are_only_made_when_asked(self) -> None:
        with patch.object(wm, "get_explainer") as explainer:
            rows = wm.assess(self.ITEMS, MONDAY)["batches"]
        explainer.assert_not_called()
        self.assertTrue(all(row["explanation"] is None for row in rows))

    def test_chances_still_work_without_shap(self) -> None:
        with patch.object(wm, "get_explainer", side_effect=ImportError("no shap")), self.assertLogs(wm.__name__, "WARNING"):
            rows = wm.assess(self.ITEMS, MONDAY, with_reasons=True)["batches"]
        self.assertIsNotNone(rows[0]["probability"])
        self.assertIsNone(rows[0]["explanation"])


class WasteRiskApiTest(unittest.TestCase):
    """Runs against an in-memory SQLite database, never the real Neon database."""

    def setUp(self) -> None:
        wm.reset_model_cache()
        self.engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
        Base.metadata.create_all(self.engine)
        factory = sessionmaker(bind=self.engine, expire_on_commit=False)

        def override_db():
            with factory() as db:
                yield db

        app.dependency_overrides[get_db] = override_db
        self.today_patch = patch("app.api.routes.inventory._today", return_value=MONDAY)
        self.today_patch.start()
        self.client = TestClient(app)
        with factory() as db:
            db.add(Restaurant(name="Green Room Bistro", currency_code="LKR"))
            db.add(User(full_name="Admin", email="admin@example.com", password_hash=PASSWORD_HASH, role=ROLE_ADMIN))
            db.add(User(full_name="Guest", email="guest@example.com", password_hash=PASSWORD_HASH, role=ROLE_USER))
            db.commit()

    def tearDown(self) -> None:
        self.today_patch.stop()
        app.dependency_overrides.clear()
        self.engine.dispose()
        wm.reset_model_cache()

    def headers(self, email: str = "admin@example.com") -> dict:
        token = self.client.post("/api/auth/login", json={"email": email, "password": "password-1"}).json()["access_token"]
        return {"Authorization": f"Bearer {token}"}

    def add_stock(self, headers: dict) -> None:
        response = self.client.post(
            "/api/inventory/items",
            headers=headers,
            json={
                "name": "Chicken",
                "unit": "kg",
                "expected_weekly_usage": 14,
                "initial_delivery": {"quantity": 18, "purchase_cost_per_unit": 100, "expiry_date": str(MONDAY + timedelta(days=1)), "received_date": str(MONDAY)},
            },
        )
        self.assertEqual(response.status_code, 201, response.text)

    def test_admin_gets_the_chance_of_each_batch(self) -> None:
        headers = self.headers()
        self.add_stock(headers)
        before = self.client.get("/api/inventory/items", headers=headers).json()
        response = self.client.get("/api/inventory/waste-risk", headers=headers)
        self.assertEqual(response.status_code, 200, response.text)
        body = response.json()
        self.assertEqual(body["model"], "Random Forest")
        self.assertEqual(body["data_note"], wm.DATA_NOTE)
        self.assertGreater(body["average_precision"], body["rule_score_average_precision"])
        self.assertAlmostEqual(body["batches"][0]["probability"], 0.91, delta=0.03)
        self.assertTrue(body["batches"][0]["alert"])
        explanation = body["batches"][0]["explanation"]
        self.assertAlmostEqual(explanation["base"] + sum(part["effect"] for part in explanation["effects"]), body["batches"][0]["probability"], places=6)
        self.assertEqual(self.client.get("/api/inventory/items", headers=headers).json(), before)

    def test_missing_model_file_gives_503_and_inventory_still_works(self) -> None:
        headers = self.headers()
        self.add_stock(headers)
        with patch.object(wm, "MODEL_PATH", Path("no-such-model.joblib")):
            self.assertEqual(self.client.get("/api/inventory/waste-risk", headers=headers).status_code, 503)
            self.assertEqual(self.client.get("/api/inventory/items", headers=headers).status_code, 200)

    def test_needs_login_and_admin(self) -> None:
        self.assertEqual(self.client.get("/api/inventory/waste-risk").status_code, 401)
        self.assertEqual(self.client.get("/api/inventory/waste-risk", headers=self.headers("guest@example.com")).status_code, 403)


if __name__ == "__main__":
    unittest.main()
