import asyncio
import time
from collections import defaultdict, deque
from fastapi import APIRouter, UploadFile, File, Form, HTTPException, Request
from typing import Deque, Dict, Optional
from app.ml.model import plant_disease_model
from app.core.advisory import advisory_service
from app.services.weather import WeatherService
from app.services.gemini_agronomist import analyze_leaf_with_gemini
from app.core.config import settings

router = APIRouter(prefix="/diagnose", tags=["Diagnostics"])

ALLOWED_CONTENT_TYPES = {"image/jpeg", "image/png", "image/webp", "image/jpg"}
MAX_FILE_SIZE = 15 * 1024 * 1024  # 15 MB

# Lightweight single-instance sliding-window rate limiter (upgrade to Redis in multi-worker prod)
_RATE_WINDOW_SEC = 60.0
_MAX_TRACKED_IPS = 2048
_request_timestamps: Dict[str, Deque[float]] = defaultdict(deque)


def _check_rate_limit(request: Request) -> None:
    limit = settings.DIAGNOSE_RATE_LIMIT_PER_MIN
    if limit <= 0:
        return

    forwarded_for = request.headers.get("x-forwarded-for")
    client_ip = (
        forwarded_for.split(",")[0].strip()
        if forwarded_for
        else (request.client.host if request.client else "unknown")
    )
    now = time.monotonic()

    if len(_request_timestamps) >= _MAX_TRACKED_IPS and client_ip not in _request_timestamps:
        # Evict stale buckets before inserting a new IP
        stale_ips = [
            ip for ip, dq in _request_timestamps.items()
            if not dq or (now - dq[-1]) >= _RATE_WINDOW_SEC
        ]
        for ip in stale_ips:
            del _request_timestamps[ip]
        if len(_request_timestamps) >= _MAX_TRACKED_IPS:
            oldest_ip = next(iter(_request_timestamps))
            del _request_timestamps[oldest_ip]

    timestamps = _request_timestamps[client_ip]
    while timestamps and (now - timestamps[0]) >= _RATE_WINDOW_SEC:
        timestamps.popleft()

    if len(timestamps) >= limit:
        raise HTTPException(
            status_code=429,
            detail="Too many diagnostic requests. Please wait a minute before trying again."
        )
    timestamps.append(now)


@router.post("")
async def diagnose_crop(
    request: Request,
    image: UploadFile = File(...),
    latitude: Optional[float] = Form(None),
    longitude: Optional[float] = Form(None),
    city: Optional[str] = Form(None)
):
    """
    Analyzes an uploaded leaf image via a 3-Stage Hierarchical Field Pipeline:
    - Stage 1: Fast CV Pre-filter (<50ms) for blur and foliage validation.
    - Stage 2: Deep Computer Vision classification on local fine-tuned PyTorch model.
    - Stage 3: Multimodal Gemini 2.5 Flash Vision for low confidence / complex field photos.
    Returns dynamic AI prescriptions when available, with verified CIBRC database as fallback.
    """
    _check_rate_limit(request)

    if image.content_type not in ALLOWED_CONTENT_TYPES:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported file type '{image.content_type}'. Please upload a valid image (JPEG, PNG, or WebP)."
        )

    image_bytes = await image.read()
    if len(image_bytes) > MAX_FILE_SIZE:
        raise HTTPException(
            status_code=400,
            detail="File size exceeds the 15MB limit. Please provide a compressed image."
        )

    if len(image_bytes) == 0:
        raise HTTPException(
            status_code=400,
            detail="The uploaded file is empty. Please capture or upload a valid leaf photo."
        )

    # 1. Run Stage 1 Validation & Stage 2 Deep Vision off the event loop
    try:
        prediction_result = await asyncio.to_thread(plant_disease_model.predict, image_bytes)
    except ValueError as val_err:
        raise HTTPException(status_code=400, detail=str(val_err))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Diagnostic model failed: {str(exc)}")

    # Check if Stage 1 or Stage 2 rejected the image as blurry / non-leaf / trash
    if prediction_result.get("stage_applied") in ("stage1_rejected", "stage2_trash_rejected"):
        return {
            "status": "rejected",
            "stage_applied": prediction_result["stage_applied"],
            "validation": prediction_result["validation"],
            "diagnosis": None,
            "is_confident": False,
            "top_candidates": [],
            "advisory": None,
            "weather_context": None
        }

    # 2. Fetch Weather Telemetry if location provided & API key available
    weather_data = None
    if settings.OPENWEATHER_API_KEY.strip() and ((latitude is not None and longitude is not None) or city):
        try:
            weather_data = await WeatherService.get_current_weather(
                lat=latitude, lon=longitude, city=city
            )
        except Exception:
            weather_data = None

    # 3. Dynamic Gemini Multimodal Analysis Check
    # If local vision confidence is low (< 70%) OR if GEMINI_API_KEY is configured:
    # Send image to Gemini to diagnose everything dynamically from the leaf photo!
    top_pred = prediction_result.get("diagnosis")
    local_confidence = top_pred.get("confidence_score", 0.0) if top_pred else 0.0
    needs_dynamic_gemini = (
        bool(settings.GEMINI_API_KEY.strip()) and 
        (local_confidence < (settings.CONFIDENCE_THRESHOLD * 100) or not prediction_result.get("is_confident"))
    )

    if needs_dynamic_gemini:
        try:
            gemini_result = await asyncio.wait_for(
                asyncio.to_thread(
                    analyze_leaf_with_gemini, image_bytes, weather_context=weather_data
                ),
                timeout=14.0,
            )
        except asyncio.TimeoutError:
            gemini_result = None
        if gemini_result and gemini_result.get("is_plant_leaf") is False:
            val = dict(prediction_result["validation"])
            val.update({
                "is_valid": False,
                "has_foliage": False,
                "issue_type": "non_leaf",
                "message": gemini_result.get("reason", "No crop leaf detected in this photo."),
                "message_hi": gemini_result.get("reason_hi", "इस फोटो में कोई फसल या पत्ती नहीं दिख रही। कृपया पौधे की पत्ती की साफ़ फोटो लें।")
            })
            return {
                "status": "rejected",
                "stage_applied": "stage3_trash_rejected",
                "validation": val,
                "diagnosis": None,
                "is_confident": False,
                "top_candidates": [],
                "advisory": None,
                "weather_context": weather_data
            }

        if gemini_result and gemini_result.get("diagnosis"):
            return {
                "status": "success",
                "stage_applied": "stage3_gemini_multimodal_live",
                "validation": prediction_result["validation"],
                "diagnosis": gemini_result["diagnosis"],
                "is_confident": True,
                "top_candidates": prediction_result.get("top_candidates", []),
                "advisory": gemini_result["advisory"],
                "weather_context": weather_data,
                "is_live_ai": True
            }

    # Reject extremely low-certainty fallback predictions instead of giving dangerous guesswork
    if local_confidence < (settings.MIN_ACCEPTABLE_CONFIDENCE * 100):
        val = dict(prediction_result["validation"])
        val.update({
            "is_valid": False,
            "has_foliage": False,
            "issue_type": "non_leaf",
            "message": f"Uncertain image (only {local_confidence:.1f}% leaf match). Please frame a close-up, well-lit photo of a single crop leaf.",
            "message_hi": f"फोटो स्पष्ट नहीं है (केवल {local_confidence:.1f}% मिलान)। कृपया उजाले में फसल की पत्ती की नज़दीकी और साफ़ फोटो लें।"
        })
        return {
            "status": "rejected",
            "stage_applied": "stage2_low_confidence_rejected",
            "validation": val,
            "diagnosis": None,
            "is_confident": False,
            "top_candidates": [],
            "advisory": None,
            "weather_context": weather_data
        }

    # 4. Fallback to Verified CIBRC Knowledge Base
    advisory = await advisory_service.get_enhanced_advisory(
        diagnosis=prediction_result["diagnosis"],
        weather_context=weather_data
    )

    return {
        "status": "success",
        "stage_applied": prediction_result.get("stage_applied", "stage2_cv"),
        "validation": prediction_result["validation"],
        "diagnosis": prediction_result["diagnosis"],
        "is_confident": prediction_result["is_confident"],
        "top_candidates": prediction_result["top_candidates"],
        "advisory": advisory,
        "weather_context": weather_data,
        "is_live_ai": False
    }
