import json
import os
import sys
import unittest
from unittest.mock import AsyncMock, MagicMock, patch
import numpy as np
import cv2
from PIL import Image
from fastapi.testclient import TestClient

# Ensure backend root is importable
BACKEND_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)

from app.main import app
from app.core.advisory import advisory_service
from app.core.config import settings
from app.ml.labels import normalize_class_label, parse_class_name
from app.ml.model import TRASH_CLASS_NAME, plant_disease_model
from app.ml.validator import validate_leaf_image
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
        onnx_path = os.path.join(BACKEND_DIR, "models", "cropdoc_efficientnet_b0.onnx")
        classes_path = os.path.join(BACKEND_DIR, "models", "cropdoc_classes.json")
        self.assertTrue(os.path.exists(onnx_path), "Expected EfficientNet-B0 ONNX model to exist")
        self.assertTrue(os.path.exists(classes_path), "Expected EfficientNet-B0 classes JSON to exist")

        with open(classes_path, "r", encoding="utf-8") as f:
            meta = json.load(f)
        self.assertEqual(meta.get("arch"), "efficientnet_b0")
        classes = meta.get("classes", [])
        self.assertEqual(len(classes), 55)
        self.assertIn(TRASH_CLASS_NAME, classes)
        self.assertIsNotNone(plant_disease_model.ort_session)

        for raw_label in classes:
            if raw_label == TRASH_CLASS_NAME:
                continue
            normalized = normalize_class_label(raw_label)
            parsed = parse_class_name(raw_label)
            self.assertNotEqual(parsed["crop"], "Unknown", f"Failed parsing {raw_label}")
            remedy = advisory_service.get_remedy(raw_label)
            self.assertIsNotNone(remedy, f"Missing remedy for {raw_label} (normalized={normalized})")

    def test_stage1_and_stage2_reject_trash_and_night_frames(self) -> None:
        # 1. Night scene with bright bokeh dots + warm skin patch -> Stage 1 rejects AND Stage 2 Trash rejects
        rng = np.random.default_rng(42)
        night_frame = rng.integers(5, 28, size=(240, 240, 3), dtype=np.uint8)
        cv2.rectangle(night_frame, (70, 50), (160, 150), (95, 130, 185), -1)  # BGR skin-tone face region
        for cx, cy in [(30, 40), (200, 60), (210, 190), (40, 200)]:
            cv2.circle(night_frame, (cx, cy), 8, (180, 230, 255), -1)

        res_night = validate_leaf_image(_encode_png(night_frame))
        self.assertFalse(res_night["is_valid"])
        self.assertEqual(res_night["issue_type"], "non_leaf")

        night_pil = Image.fromarray(cv2.cvtColor(night_frame, cv2.COLOR_BGR2RGB))
        _, is_non_leaf, trash_prob = plant_disease_model._predict_stage2(night_pil)
        self.assertTrue(is_non_leaf, f"Expected Stage 2 to flag night selfie as trash (trash_prob={trash_prob:.3f})")

        # 2. Blurry green image -> Stage 1 rejects as blurry
        flat_green = np.full((200, 200, 3), (30, 160, 30), dtype=np.uint8)
        res_blurry = validate_leaf_image(_encode_png(flat_green))
        self.assertFalse(res_blurry["is_valid"])
        self.assertEqual(res_blurry["issue_type"], "blurry")

        # 3. Sharp leaf-like green texture -> Stage 1 accepts
        leaf_img = np.full((240, 240, 3), (35, 150, 35), dtype=np.uint8)
        for y in range(10, 230, 12):
            cv2.line(leaf_img, (15, y), (225, y + 6), (20, 95, 20), 2)
        res_valid = validate_leaf_image(_encode_png(leaf_img))
        self.assertTrue(res_valid["is_valid"])
        self.assertTrue(res_valid["has_foliage"])

    def test_weather_offline_fallback_and_hindi_mapping(self) -> None:
        self.assertEqual(WeatherService.CONDITION_HI_MAP["Rain"], "बारिश")
        risks = WeatherService.calculate_agro_risks(temp_c=28.0, humidity=70, rain_mm=2.0, wind_kmh=5.0)
        self.assertFalse(risks["is_spraying_favorable"])

        # Missing OpenWeather API key must return 503 instead of hardcoded fake numbers
        with patch.object(settings, "OPENWEATHER_API_KEY", ""):
            res_no_key = self.client.get("/api/weather", params={"city": "Ludhiana"})
        self.assertEqual(res_no_key.status_code, 503)

        # Network failure to OpenWeather must return 503 instead of hardcoded fake numbers
        mock_err = MagicMock()
        mock_err.__aenter__ = AsyncMock(return_value=mock_err)
        mock_err.__aexit__ = AsyncMock(return_value=False)
        mock_err.get = AsyncMock(side_effect=RuntimeError("offline"))
        with patch.object(settings, "OPENWEATHER_API_KEY", "test_key"), \
             patch("app.services.weather.httpx.AsyncClient", return_value=mock_err):
            res_503 = self.client.get("/api/weather", params={"city": "Ludhiana"})
        self.assertEqual(res_503.status_code, 503)

        # Fake city 404 from OpenWeatherMap must return HTTP 404 instead of offline fallback
        mock_resp = MagicMock(status_code=404)
        mock_client = MagicMock()
        mock_client.__aenter__ = AsyncMock(return_value=mock_client)
        mock_client.__aexit__ = AsyncMock(return_value=False)
        mock_client.get = AsyncMock(return_value=mock_resp)
        with patch.object(settings, "OPENWEATHER_API_KEY", "test_key"), \
             patch("app.services.weather.httpx.AsyncClient", return_value=mock_client):
            res_404 = self.client.get("/api/weather", params={"city": "gsg"})
        self.assertEqual(res_404.status_code, 404)
        self.assertIn("not found", res_404.json()["detail"].lower())

    def test_mandi_fallback_and_filtering(self) -> None:
        from app.services.mandi import MandiService

        MandiService._live_cache.clear()
        MandiService._cooldown_until = 0.0

        # Missing API key must return zero hardcoded prices with api_key_not_configured reason
        with patch.object(settings, "DATA_GOV_IN_API_KEY", ""):
            res = self.client.get("/api/mandi/prices", params={"state": "Maharashtra", "crop": "Onion"})
        self.assertEqual(res.status_code, 200)
        body = res.json()
        self.assertEqual(body["status"], "success")
        self.assertEqual(body["count"], 0)
        self.assertEqual(body["prices"], [])
        self.assertTrue(body["is_fallback"])
        self.assertEqual(body["fallback_reason"], "api_key_not_configured")

        # Network / upstream error must return zero hardcoded prices with upstream_unavailable reason
        MandiService._live_cache.clear()
        mock_err_client = MagicMock()
        mock_err_client.__aenter__ = AsyncMock(return_value=mock_err_client)
        mock_err_client.__aexit__ = AsyncMock(return_value=False)
        mock_err_client.get = AsyncMock(side_effect=RuntimeError("offline"))
        with patch.object(settings, "DATA_GOV_IN_API_KEY", "fake_key"), \
             patch("app.services.mandi.httpx.AsyncClient", return_value=mock_err_client):
            err_res = self.client.get("/api/mandi/prices", params={"state": "Punjab"})
        self.assertEqual(err_res.status_code, 200)
        err_body = err_res.json()
        self.assertEqual(err_body["count"], 0)
        self.assertEqual(err_body["prices"], [])
        self.assertTrue(err_body["is_fallback"])
        self.assertEqual(err_body["fallback_reason"], "upstream_unavailable")
        MandiService._cooldown_until = 0.0

        # All-India metadata must cover all 28 States + 8 UTs = 36 regions
        meta = self.client.get("/api/mandi/meta")
        self.assertEqual(meta.status_code, 200)
        states = meta.json()["states"]
        self.assertEqual(len(states), 36)
        self.assertIn("Bihar", states)
        self.assertIn("Jammu and Kashmir", states)
        self.assertIn("Kerala", states)

        # Offline GPS nearest mandi hub resolution (patched so no external HTTP call runs in unit tests)
        with patch.object(settings, "OPENWEATHER_API_KEY", ""):
            nearest_mh = self.client.get("/api/mandi/nearest", params={"lat": 19.99, "lon": 73.79})
            self.assertEqual(nearest_mh.status_code, 200)
            self.assertEqual(nearest_mh.json()["state"], "Maharashtra")
            self.assertEqual(nearest_mh.json()["district"], "Nashik")
            self.assertEqual(nearest_mh.json()["source"], "offline_haversine")

            nearest_br = self.client.get("/api/mandi/nearest", params={"lat": 25.60, "lon": 85.14})
            self.assertEqual(nearest_br.status_code, 200)
            self.assertEqual(nearest_br.json()["state"], "Bihar")
            self.assertEqual(nearest_br.json()["district"], "Patna")

    def test_mandi_location_and_crop_search_endpoints(self) -> None:
        # Prefix location search for Pune must rank Pune District first without flooding Punjab
        res_pun = self.client.get("/api/mandi/locations/search", params={"q": "pun", "include_villages": "false"})
        self.assertEqual(res_pun.status_code, 200)
        items = res_pun.json()["results"]
        self.assertGreaterEqual(len(items), 1)
        self.assertEqual(items[0]["name"], "Pune")
        self.assertEqual(items[0]["state"], "Maharashtra")

        # Typo-tolerant district search
        res_typo = self.client.get("/api/mandi/locations/search", params={"q": "Ludiyana", "include_villages": "false"})
        self.assertEqual(res_typo.status_code, 200)
        self.assertTrue(any(r["district"] == "Ludhiana" and r["state"] == "Punjab" for r in res_typo.json()["results"]))

        # Crop alias search ("bhindi" -> Bhindi(Ladies Finger), "gehu" -> Wheat)
        res_crop = self.client.get("/api/mandi/crops/search", params={"q": "bhindi"})
        self.assertEqual(res_crop.status_code, 200)
        self.assertTrue(any("Bhindi" in c["name"] for c in res_crop.json()["results"]))

        res_hi = self.client.get("/api/mandi/crops/search", params={"q": "gehu"})
        self.assertEqual(res_hi.status_code, 200)
        self.assertTrue(any(c["name"] == "Wheat" for c in res_hi.json()["results"]))

    def test_mandi_three_tier_live_fallback_when_today_empty(self) -> None:
        from app.services.mandi import MandiService

        MandiService._live_cache.clear()
        MandiService._latest_daily_date = None
        MandiService._cooldown_until = 0.0

        # Tier 1 returns 0 records, Tier 2 discovers 01/12/2026 and returns live records
        async def fake_get(url, params=None, **kwargs):
            resp = MagicMock(status_code=200)
            if "9ef84268" in url:
                resp.json.return_value = {"records": []}
            elif params and params.get("limit") == 1:
                resp.json.return_value = {"total": 16890, "records": [{"Arrival_Date": params.get("filters[Arrival_Date]")}]}
            else:
                resp.json.return_value = {
                    "total": 1,
                    "records": [
                        {
                            "State": "Punjab",
                            "District": "Ludhiana",
                            "Market": "Khanna APMC",
                            "Commodity": "Wheat",
                            "Variety": "HD 3086",
                            "Arrival_Date": "01/12/2026",
                            "Min_Price": "2300",
                            "Max_Price": "2480",
                            "Modal_Price": "2400",
                        }
                    ],
                }
            return resp

        mock_client = MagicMock()
        mock_client.__aenter__ = AsyncMock(return_value=mock_client)
        mock_client.__aexit__ = AsyncMock(return_value=False)
        mock_client.get = AsyncMock(side_effect=fake_get)

        with patch.object(settings, "DATA_GOV_IN_API_KEY", "fake_key"), \
             patch("app.services.mandi.httpx.AsyncClient", return_value=mock_client):
            res = self.client.get("/api/mandi/prices", params={"state": "Punjab", "crop": "Wheat"})

        self.assertEqual(res.status_code, 200)
        body = res.json()
        self.assertFalse(body["is_fallback"])
        self.assertEqual(body["count"], 1)
        self.assertEqual(body["prices"][0]["market"], "Khanna APMC")
        self.assertEqual(body["prices"][0]["modal_price"], 2400)

        # Ensure multi-word state ("Uttar Pradesh") never returns leaked records from "Andhra Pradesh"
        MandiService._live_cache.clear()
        MandiService._latest_daily_date = None

        async def fake_get_bleed(url, params=None, **kwargs):
            resp = MagicMock(status_code=200)
            if "9ef84268" in url:
                resp.json.return_value = {
                    "records": [
                        {
                            "state": "Andhra Pradesh",
                            "district": "Prakasam",
                            "market": "Maddipadu APMC",
                            "commodity": "Wheat",
                            "arrival_date": "02/12/2026",
                            "min_price": 2100,
                            "max_price": 2300,
                            "modal_price": 2200,
                        }
                    ]
                }
            elif params and params.get("limit") == 1:
                resp.json.return_value = {"total": 16890, "records": [{"Arrival_Date": params.get("filters[Arrival_Date]")}]}
            else:
                resp.json.return_value = {
                    "total": 1,
                    "records": [
                        {
                            "State": "Uttar Pradesh",
                            "District": "Agra",
                            "Market": "Achnera APMC",
                            "Commodity": "Wheat",
                            "Variety": "Dara",
                            "Arrival_Date": "01/12/2026",
                            "Min_Price": "2350",
                            "Max_Price": "2450",
                            "Modal_Price": "2410",
                        }
                    ],
                }
            return resp

        mock_bleed_client = MagicMock()
        mock_bleed_client.__aenter__ = AsyncMock(return_value=mock_bleed_client)
        mock_bleed_client.__aexit__ = AsyncMock(return_value=False)
        mock_bleed_client.get = AsyncMock(side_effect=fake_get_bleed)

        with patch.object(settings, "DATA_GOV_IN_API_KEY", "fake_key"), \
             patch("app.services.mandi.httpx.AsyncClient", return_value=mock_bleed_client):
            up_res = self.client.get("/api/mandi/prices", params={"state": "Uttar Pradesh"})

        self.assertEqual(up_res.status_code, 200)
        up_body = up_res.json()
        self.assertFalse(up_body["is_fallback"])
        self.assertEqual(up_body["count"], 1)
        self.assertEqual(up_body["prices"][0]["state"], "Uttar Pradesh")
        self.assertEqual(up_body["prices"][0]["market"], "Achnera APMC")

    def test_tts_endpoint_synthesizes_hindi_and_validates_input(self) -> None:
        bad = self.client.post("/api/tts", json={"text": "   ", "lang": "hi"})
        self.assertEqual(bad.status_code, 400)

        with patch("app.api.tts._synthesize_mp3", return_value=b"ID3_MP3_MOCK"):
            ok = self.client.post("/api/tts", json={"text": "फसल स्वस्थ है", "lang": "hi"})
        self.assertEqual(ok.status_code, 200)
        self.assertEqual(ok.headers["content-type"], "audio/mpeg")
        self.assertEqual(ok.content, b"ID3_MP3_MOCK")

    def test_health_and_diagnose_rejection_gates(self) -> None:
        health = self.client.get("/api/health")
        self.assertEqual(health.status_code, 200)
        health_json = health.json()
        self.assertEqual(health_json["status"], "healthy")
        self.assertEqual(health_json["model_arch"], "efficientnet_b0")
        self.assertEqual(health_json["model_classes_count"], 55)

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
        self.assertEqual(rejected.json()["status"], "rejected")
        self.assertEqual(rejected.json()["stage_applied"], "stage1_rejected")

        # Low-certainty (<30%) Stage 2 fallback when Gemini unavailable -> rejected instead of pesticide advice
        leaf_img = np.full((240, 240, 3), (35, 150, 35), dtype=np.uint8)
        for y in range(10, 230, 12):
            cv2.line(leaf_img, (15, y), (225, y + 6), (20, 95, 20), 2)
        low_conf_mock = {
            "stage_applied": "stage2_cv",
            "validation": {
                "is_valid": True,
                "is_blurry": False,
                "has_foliage": True,
                "blur_score": 80.0,
                "foliage_ratio": 90.0,
                "issue_type": None,
                "message": "ok",
                "message_hi": "ok",
            },
            "diagnosis": {
                "raw_label": "Corn_(maize)___Cercospora_leaf_spot Gray_leaf_spot",
                "crop": "Corn",
                "condition": "Gray leaf spot",
                "is_healthy": False,
                "display_name": "Corn - Gray leaf spot",
                "confidence_score": 13.04,
            },
            "top_candidates": [],
            "is_confident": False,
        }
        with patch.object(plant_disease_model, "predict", return_value=low_conf_mock), \
             patch.object(settings, "GEMINI_API_KEY", ""):
            low_res = self.client.post(
                "/api/diagnose",
                files={"image": ("unclear.png", _encode_png(leaf_img), "image/png")},
            )
        self.assertEqual(low_res.status_code, 200)
        self.assertEqual(low_res.json()["status"], "rejected")
        self.assertEqual(low_res.json()["stage_applied"], "stage2_low_confidence_rejected")


if __name__ == "__main__":
    unittest.main()
