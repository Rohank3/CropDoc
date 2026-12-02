import io
import json
import os
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
import onnxruntime as ort
from PIL import Image

from app.core.config import settings
from app.ml.labels import (
    ALL_CROP_CLASSES,
    PLANT_VILLAGE_CLASSES,
    normalize_class_label,
    parse_class_name,
)
from app.ml.validator import validate_leaf_image

TRASH_CLASS_NAME = "Non_Leaf___Trash"
TRASH_PROB_THRESHOLD = 0.35

_IMAGENET_MEAN = np.array([0.485, 0.456, 0.406], dtype=np.float32).reshape(1, 1, 3)
_IMAGENET_STD = np.array([0.229, 0.224, 0.225], dtype=np.float32).reshape(1, 1, 3)


def _preprocess_pil(image: Image.Image) -> np.ndarray:
    """Matches torchvision Resize(256) + CenterCrop(224) + ImageNet normalization."""
    w, h = image.size
    if w < h:
        new_w = 256
        new_h = int(round(h * (256.0 / w)))
    else:
        new_h = 256
        new_w = int(round(w * (256.0 / h)))

    resized = image.resize((new_w, new_h), Image.Resampling.BILINEAR)
    left = (new_w - 224) // 2
    top = (new_h - 224) // 2
    cropped = resized.crop((left, top, left + 224, top + 224))

    arr = np.asarray(cropped, dtype=np.float32) / 255.0
    arr = (arr - _IMAGENET_MEAN) / _IMAGENET_STD
    arr = np.transpose(arr, (2, 0, 1))[None, ...]
    return np.ascontiguousarray(arr, dtype=np.float32)


def _softmax(logits: np.ndarray) -> np.ndarray:
    shifted = logits - np.max(logits)
    exp = np.exp(shifted)
    return exp / np.sum(exp)


class PlantDiseaseModel:
    def __init__(self) -> None:
        self.classes = ALL_CROP_CLASSES
        self.num_classes = len(self.classes)
        self.pv_classes = PLANT_VILLAGE_CLASSES
        self.ort_session: Optional[ort.InferenceSession] = None
        self.ort_input_name: str = "input"
        self.custom_classes: Optional[List[str]] = None
        self.arch = "efficientnet_b0"
        self.cuda_available = False
        self.device_name = "CPU"
        self._load_model()

    def _select_providers(self) -> List[str]:
        available = ort.get_available_providers()
        dev_cfg = settings.DEVICE.lower()
        if dev_cfg in ("cuda", "auto") and "CUDAExecutionProvider" in available:
            self.cuda_available = True
            self.device_name = "ONNX CUDA"
            return ["CUDAExecutionProvider", "CPUExecutionProvider"]
        self.cuda_available = False
        self.device_name = "CPU"
        return ["CPUExecutionProvider"]

    def _load_model(self) -> None:
        """Initializes lightweight ONNX Runtime EfficientNet-B0 session (~100 MB total RSS)."""
        models_dir = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "models"))
        onnx_path = os.path.join(models_dir, "cropdoc_efficientnet_b0.onnx")
        classes_path = os.path.join(models_dir, "cropdoc_classes.json")

        if settings.MODEL_WEIGHTS_PATH and settings.MODEL_WEIGHTS_PATH.endswith(".onnx"):
            onnx_path = settings.MODEL_WEIGHTS_PATH

        if os.path.exists(onnx_path):
            try:
                opts = ort.SessionOptions()
                opts.intra_op_num_threads = 2
                opts.inter_op_num_threads = 1
                opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
                providers = self._select_providers()
                self.ort_session = ort.InferenceSession(onnx_path, sess_options=opts, providers=providers)
                self.ort_input_name = self.ort_session.get_inputs()[0].name

                if os.path.exists(classes_path):
                    with open(classes_path, "r", encoding="utf-8") as f:
                        meta = json.load(f)
                    self.custom_classes = meta.get("classes")
                    self.arch = meta.get("arch", "efficientnet_b0")

                cls_cnt = len(self.custom_classes or self.classes)
                print(f"Loaded ONNX {self.arch} model ({cls_cnt} classes) on {self.device_name}.")
                return
            except Exception as e:
                print(f"Failed loading ONNX model ({e}).")
                self.ort_session = None

    def _predict_stage2(self, image: Image.Image) -> Tuple[List[Dict[str, Any]], bool, float]:
        """Executes Stage 2 deep CV classification and checks Non_Leaf___Trash probability."""
        if self.ort_session is None:
            raise RuntimeError("ONNX vision model is not loaded.")

        tensor = _preprocess_pil(image)
        logits = self.ort_session.run(None, {self.ort_input_name: tensor})[0][0]
        probs = _softmax(logits)

        class_list = self.custom_classes or self.classes
        trash_prob = 0.0
        is_non_leaf = False
        if TRASH_CLASS_NAME in class_list:
            trash_idx = class_list.index(TRASH_CLASS_NAME)
            trash_prob = float(probs[trash_idx])
            top_overall_idx = int(np.argmax(probs))
            if top_overall_idx == trash_idx or trash_prob >= TRASH_PROB_THRESHOLD:
                is_non_leaf = True

        top_k = min(5, len(class_list))
        top_indices = np.argsort(probs)[::-1][:top_k]
        top_candidates: List[Dict[str, Any]] = []
        for idx in top_indices:
            raw_cls = class_list[int(idx)]
            if raw_cls == TRASH_CLASS_NAME:
                continue
            raw_label = normalize_class_label(raw_cls)
            parsed = parse_class_name(raw_label)
            top_candidates.append({
                "raw_label": raw_label,
                "crop": parsed["crop"],
                "condition": parsed["condition"],
                "is_healthy": parsed["is_healthy"],
                "display_name": parsed["display_name"],
                "crop_hi": parsed.get("crop_hi", parsed["crop"]),
                "condition_hi": parsed.get("condition_hi", parsed["condition"]),
                "confidence_score": round(float(probs[int(idx)]) * 100, 2),
            })
            if len(top_candidates) >= 3:
                break
        return top_candidates, is_non_leaf, trash_prob

    def predict(self, image_bytes: bytes) -> Dict[str, Any]:
        """
        Runs the Hierarchical 3-Stage Field Pipeline:
        - Stage 1: Fast CV Pre-filter (<50ms) for blur and foliage validation.
        - Stage 2: ONNX EfficientNet-B0 classification + Non_Leaf___Trash OOD detection.
        """
        validation = validate_leaf_image(image_bytes)
        if not validation["is_valid"]:
            return {
                "stage_applied": "stage1_rejected",
                "validation": validation,
                "diagnosis": None,
                "top_candidates": [],
                "is_confident": False,
            }

        try:
            image = Image.open(io.BytesIO(image_bytes)).convert("RGB")
        except Exception as e:
            raise ValueError(f"Invalid image format: {str(e)}")

        top_candidates, is_non_leaf, trash_prob = self._predict_stage2(image)
        if is_non_leaf or not top_candidates:
            return {
                "stage_applied": "stage2_trash_rejected",
                "validation": {
                    "is_valid": False,
                    "is_blurry": False,
                    "has_foliage": False,
                    "blur_score": validation["blur_score"],
                    "foliage_ratio": validation["foliage_ratio"],
                    "issue_type": "non_leaf",
                    "message": "No crop leaf detected — this appears to be a non-plant object, person, or background scene.",
                    "message_hi": "इस फोटो में फसल की पत्ती नहीं दिखाई दे रही — कृपया केवल पौधे की पत्ती की साफ़ फोटो लें।",
                },
                "diagnosis": None,
                "top_candidates": [],
                "is_confident": False,
                "trash_confidence": round(trash_prob * 100, 1),
            }

        top_pred = top_candidates[0]
        is_confident = top_pred["confidence_score"] >= (settings.CONFIDENCE_THRESHOLD * 100)

        return {
            "stage_applied": "stage2_cv",
            "validation": validation,
            "diagnosis": top_pred,
            "top_candidates": top_candidates,
            "is_confident": is_confident,
        }


# Global singleton model instance
plant_disease_model = PlantDiseaseModel()
