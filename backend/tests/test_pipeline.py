import io
import os
import sys
import unittest
from unittest.mock import patch
import numpy as np
import cv2
import torch
from fastapi.testclient import TestClient

# Ensure backend root is importable
BACKEND_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)

from app.main import app
from app.core.advisory import advisory_service
from app.core.config import settings
from app.ml.labels import normalize_class_label, parse_class_name
from app.ml.validator import validate_leaf_image
from app.services.mandi import MandiService
from app.services.weather import WeatherService


def _encode_png(bgr_image: np.ndarray) -> bytes:
    ok, buf = cv2.imencode(".png", bgr_image)
    assert ok
    return buf.tobytes()


class CropDocBackendTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.client = TestClient(app)

    def test_checkpoint_classes_normalize_and_match_remedies(self) -> None:
        ckpt_path = os.path.join(BACKEND_DIR, "models", "cropdoc_mobilenetv2.pth")
        self.assertTrue(os.path.exists(ckpt_path), "Expected trained checkpoint to exist")
        ckpt = torch.load(ckpt_path, map_location="cpu", weights_only=False)
        classes = ckpt.get("classes", [])
        self.assertEqual(len(classes), 15)

        for raw_label in classes:
            normalized = normalize_class_label(raw_label)
            parsed = parse_class_name(raw_label)
            self.assertNotEqual(parsed["crop"], "Unknown", f"Failed parsing {raw_label}")
            remedy = advisory_service.get_remedy(raw_label)
            self.assertIsNotNone(remedy, f"Missing remedy for {raw_label} (normalized={normalized})")

    def test_stage1_validator_rejects_non_leaf_and_accepts_textured_leaf(self) -> None:
        # 1. Non-leaf image (textured blue frame with high Laplacian variance, zero foliage)
        rng = np.random.default_rng(42)
        blue_noise = rng.integers(0, 60, size=(200, 200, 3), dtype=np.uint8)
        blue_noise[:, :, 0] = 200  # High blue channel
        res_non_leaf = validate_leaf_image(_encode_png(blue_noise))
        self.assertFalse(res_non_leaf["is_valid"])
        self.assertEqual(res_non_leaf["issue_type"], "non_leaf")

        # 2. Blurry green image (uniform green, zero edges -> blur_score ~ 0)
        flat_green = np.full((200, 200, 3), (30, 160, 30), dtype=np.uint8)
        res_blurry = validate_leaf_image(_encode_png(flat_green))
        self.assertFalse(res_blurry["is_valid"])
        self.assertEqual(res_blurry["issue_type"], "blurry")

        # 3. Sharp leaf-like green texture -> accepted
        leaf_img = np.full((240, 240, 3), (35, 150, 35), dtype=np.uint8)
        for y in range(10, 230, 12):
            cv2.line(leaf_img, (15, y), (225, y + 6), (20, 95, 20), 2)
        res_valid = validate_leaf_image(_encode_png(leaf_img))
        self.assertTrue(res_valid["is_valid"])
        self.assertTrue(res_valid["has_foliage"])

    def test_weather_offline_fallback_and_hindi_mapping(self) -> None:
        self.assertEqual(WeatherService.CONDITION_HI_MAP["Rain"], "बारिश")
        fallback = WeatherService.get_fallback_weather(city="Ludhiana")
        self.assertTrue(fallback["is_fallback"])
        self.assertTrue(fallback["field_offline_mode"])
        risks = WeatherService.calculate_agro_risks(temp_c=28.0, humidity=70, rain_mm=2.0, wind_kmh=5.0)
        self.assertFalse(risks["is_spraying_favorable"])

    def test_mandi_fallback_and_filtering(self) -> None:
        with patch.object(settings, "DATA_GOV_IN_API_KEY", ""):
            res = self.client.get("/api/mandi/prices", params={"state": "Maharashtra", "crop": "Onion"})
        self.assertEqual(res.status_code, 200)
        body = res.json()
        self.assertEqual(body["status"], "success")
        self.assertGreaterEqual(body["count"], 1)
        self.assertTrue(body["is_fallback"])
        for rec in body["prices"]:
            self.assertNotIn("Live", rec["last_updated"])

    def test_health_and_diagnose_validation_endpoints(self) -> None:
        health = self.client.get("/api/health")
        self.assertEqual(health.status_code, 200)
        self.assertEqual(health.json()["status"], "healthy")
        self.assertIn("mandi_live_configured", health.json())

        # Unsupported file type -> 400
        bad_mime = self.client.post(
            "/api/diagnose",
            files={"image": ("notes.txt", b"hello", "text/plain")},
        )
        self.assertEqual(bad_mime.status_code, 400)

        # Non-leaf PNG -> Stage 1 rejected
        rng = np.random.default_rng(7)
        blue_noise = rng.integers(0, 50, size=(160, 160, 3), dtype=np.uint8)
        blue_noise[:, :, 0] = 220
        rejected = self.client.post(
            "/api/diagnose",
            files={"image": ("shoe.png", _encode_png(blue_noise), "image/png")},
        )
        self.assertEqual(rejected.status_code, 200)
        self.assertEqual(rejected.json()["stage_applied"], "stage1_rejected")
        self.assertEqual(rejected.json()["status"], "rejected")


if __name__ == "__main__":
    unittest.main()
