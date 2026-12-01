"""Stage 1: Fast Computer Vision Pre-Filter for leaf presence and blur validation (<50ms)."""

import cv2
import numpy as np
from typing import Dict, Any

BLUR_THRESHOLD = 30.0  # Laplacian variance threshold for motion blur
MIN_FOLIAGE_RATIO = 0.10  # Minimum 10% foliar / necrotic plant pigment in frame
MIN_GREEN_CHROMA_RATIO = 0.03  # Require >=3% green/yellowish chlorophyll so skin/night lights alone fail
MIN_BRIGHTNESS_WITHOUT_GREEN = 42.0  # Reject dark/night frames lacking strong green leaf presence

def validate_leaf_image(image_bytes: bytes) -> Dict[str, Any]:
    """
    Validates that an uploaded photo is a clear crop leaf.
    Rejects blurry shots, completely dark/blank frames, and non-crop objects (shoes, walls, faces, vehicles).
    """
    nparr = np.frombuffer(image_bytes, np.uint8)
    img_bgr = cv2.imdecode(nparr, cv2.IMREAD_COLOR)

    if img_bgr is None:
        return {
            "is_valid": False,
            "is_blurry": True,
            "has_foliage": False,
            "blur_score": 0.0,
            "foliage_ratio": 0.0,
            "issue_type": "corrupted",
            "message": "Unable to read image file. Please capture or upload a valid photo.",
            "message_hi": "फोटो फाइल पढ़ी नहीं जा सकी। कृपया दोबारा फोटो खींचें।"
        }

    h, w = img_bgr.shape[:2]
    if h < 80 or w < 80:
        return {
            "is_valid": False,
            "is_blurry": False,
            "has_foliage": False,
            "blur_score": 0.0,
            "foliage_ratio": 0.0,
            "issue_type": "low_resolution",
            "message": "Image resolution is too low for accurate leaf diagnosis.",
            "message_hi": "फोटो का रिज़ॉल्यूशन बहुत कम है। कृपया साफ़ फोटो खींचें।"
        }

    # Resize to standardized dimension for uniform metric calculation (<15ms)
    scale_w = 400
    scale_h = int(h * (400.0 / w)) if w > 0 else 400
    resized_bgr = cv2.resize(img_bgr, (scale_w, scale_h), interpolation=cv2.INTER_AREA)

    # 1. Blur Detection using Laplacian Variance
    gray = cv2.cvtColor(resized_bgr, cv2.COLOR_BGR2GRAY)
    blur_score = float(cv2.Laplacian(gray, cv2.CV_64F).var())
    is_blurry = blur_score < BLUR_THRESHOLD

    # 2. Foliage Chroma Ratio Detection in HSV
    hsv = cv2.cvtColor(resized_bgr, cv2.COLOR_BGR2HSV)
    mean_brightness = float(hsv[:, :, 2].mean())

    # Healthy & chlorotic green/yellow foliar range: H: 25-95, S: 32-255, V: 28-255
    lower_green = np.array([25, 32, 28])
    upper_green = np.array([95, 255, 255])
    mask_green = cv2.inRange(hsv, lower_green, upper_green)

    # Necrotic / blight / brown lesion foliar range: H: 10-24, S: 45-255, V: 35-210
    lower_brown = np.array([10, 45, 35])
    upper_brown = np.array([24, 255, 210])
    mask_brown = cv2.inRange(hsv, lower_brown, upper_brown)

    total_pixels = scale_w * scale_h
    green_pixels = cv2.countNonZero(mask_green)
    total_foliage_pixels = cv2.countNonZero(cv2.bitwise_or(mask_green, mask_brown))
    green_ratio = float(green_pixels) / float(total_pixels) if total_pixels > 0 else 0.0
    foliage_ratio = float(total_foliage_pixels) / float(total_pixels) if total_pixels > 0 else 0.0

    is_too_dark = mean_brightness < MIN_BRIGHTNESS_WITHOUT_GREEN and green_ratio < 0.12
    has_foliage = (
        not is_too_dark
        and foliage_ratio >= MIN_FOLIAGE_RATIO
        and green_ratio >= MIN_GREEN_CHROMA_RATIO
    )

    # Final verdict
    if is_blurry:
        return {
            "is_valid": False,
            "is_blurry": True,
            "has_foliage": has_foliage,
            "blur_score": round(blur_score, 1),
            "foliage_ratio": round(foliage_ratio * 100, 1),
            "issue_type": "blurry",
            "message": "Photo is blurry. Please hold the phone steady and tap the screen to focus on the leaf.",
            "message_hi": "फोटो धुंधली है। कृपया फोन को स्थिर रखें और पत्ती पर टैप करके फोकस करें।"
        }

    if not has_foliage:
        msg = (
            "Photo is too dark for reliable leaf inspection. Please photograph the leaf in daylight."
            if is_too_dark
            else "No crop leaf detected in this photo. Please capture a clear view of the plant leaf."
        )
        msg_hi = (
            "फोटो में रोशनी बहुत कम है। कृपया दिन के उजाले में पत्ती की साफ़ फोटो लें।"
            if is_too_dark
            else "इस फोटो में कोई पत्ती नहीं दिखाई दे रही। कृपया फसल की पत्ती की साफ़ फोटो लें।"
        )
        return {
            "is_valid": False,
            "is_blurry": False,
            "has_foliage": False,
            "blur_score": round(blur_score, 1),
            "foliage_ratio": round(foliage_ratio * 100, 1),
            "issue_type": "non_leaf",
            "message": msg,
            "message_hi": msg_hi
        }

    return {
        "is_valid": True,
        "is_blurry": False,
        "has_foliage": True,
        "blur_score": round(blur_score, 1),
        "foliage_ratio": round(foliage_ratio * 100, 1),
        "issue_type": None,
        "message": "Valid crop leaf confirmed.",
        "message_hi": "फसल की पत्ती सत्यापित हुई।"
    }
