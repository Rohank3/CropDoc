"""
CropDoc - Unified Agricultural Pathology & Non-Leaf (Trash) Dataset Builder
Downloads:
1. Full 38-class PlantVillage dataset (BrandonFors/Plant-Diseases-PlantVillage-Dataset)
2. Indian staple & cash crops (Rice, Cotton, Sugarcane, Chilli, Onion) mapped to remedies.json keys
3. Diverse non-leaf/OOD 'trash' photos (Human Action Recognition + ImageNette + dark/night/synthetic hard negatives)
"""

import argparse
import json
import os
import random
import sys
from typing import Dict
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

BACKEND_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
REMEDIES_PATH = os.path.join(BACKEND_DIR, "app", "data", "remedies.json")

# Explicit source -> canonical remedies.json key mappings for Indian crops
INDIAN_SOURCE_SPECS = [
    {
        "repo": "Project-AgML/rice_leaf_disease_classification",
        "split": "train",
        "label_col": "label",
        "map": {
            "Leaf_Blast": "Rice___Leaf_Blast",
            "Bacterial_Leaf_Blight": "Rice___Bacterial_Blight",
            "Brown_Spot": "Rice___Brown_Spot",
            "Healthy_Rice_Leaf": "Rice___healthy",
        },
    },
    {
        "repo": "Project-AgML/cotton_leaf_disease_classification_bangladesh_2",
        "split": "train",
        "label_col": "label",
        "map": {
            "Bacterial Blight": "Cotton___Bacterial_Blight",
            "Curl Virus": "Cotton___Leaf_Curl_Virus",
            "Healthy Leaf": "Cotton___healthy",
        },
    },
    {
        "repo": "Project-AgML/sugarcane_leaf_disease_classification",
        "split": "train",
        "label_col": "label",
        "map": {
            "BrownRust": "Sugarcane___Rust",
            "Healthy": "Sugarcane___healthy",
        },
    },
    {
        "repo": "WaruniSHA/chilli-diseases",
        "split": "train",
        "label_col": "label",
        "map": {
            "Chilli Leaf Curl Disease": "Chilli___Leaf_Curl",
            "Anthracnose": "Chilli___Anthracnose_Dieback",
            "good": "Chilli___healthy",
        },
    },
    {
        "repo": "Project-AgML/COLD_onion_leaf_disease_classification",
        "split": "train",
        "label_col": "label",
        "map": {
            "purple blotch": "Onion___Purple_Blotch",
            "Stemphylium leaf blight and collectrichum leaf blight": "Onion___Stemphylium_Blight",
            "healthy": "Onion___healthy",
        },
    },
]


def _save_pil_rgb(img: Image.Image, out_path: str, max_size: int = 384) -> None:
    rgb = img.convert("RGB")
    if max(rgb.size) > max_size:
        rgb.thumbnail((max_size, max_size), Image.Resampling.BILINEAR)
    rgb.save(out_path, format="JPEG", quality=92)


def _existing_count(folder: str) -> int:
    if not os.path.isdir(folder):
        return 0
    return len([f for f in os.listdir(folder) if f.lower().endswith((".jpg", ".jpeg", ".png"))])


def _extract_hf_dataset(
    repo_id: str,
    dest: str,
    label_map: Dict[str, str],
    limit_per_class: int,
    label_col: str = "label",
    split: str = "train",
) -> int:
    from datasets import load_dataset

    print(f"[CropDoc Data] Loading {repo_id} ({split})...")
    ds = load_dataset(repo_id, split=split)
    names = ds.features[label_col].names
    # Shuffle deterministically so sampling is evenly distributed across classes
    ds = ds.shuffle(seed=42)

    counts: Dict[str, int] = {}
    for target_cls in set(label_map.values()):
        cls_dir = os.path.join(dest, target_cls)
        os.makedirs(cls_dir, exist_ok=True)
        counts[target_cls] = _existing_count(cls_dir)

    if all(c >= limit_per_class for c in counts.values()):
        print(f" -> Skipping {repo_id}: target classes already have >= {limit_per_class} images.")
        return 0

    added = 0
    for item in ds:
        src_name = names[item[label_col]]
        target_cls = label_map.get(src_name)
        if not target_cls:
            continue
        if counts[target_cls] >= limit_per_class:
            if all(c >= limit_per_class for c in counts.values()):
                break
            continue

        out_path = os.path.join(dest, target_cls, f"img_{counts[target_cls]:05d}.jpg")
        _save_pil_rgb(item["image"], out_path)
        counts[target_cls] += 1
        added += 1

    print(f" -> Added {added} images from {repo_id}.")
    return added


def _extract_beejx_sugarcane_redrot(dest: str, limit: int) -> int:
    """Pulls Sugarcane___Red_Rot images directly from BeejX repo folder."""
    from huggingface_hub import HfFileSystem, hf_hub_download

    target_cls = "Sugarcane___Red_Rot"
    cls_dir = os.path.join(dest, target_cls)
    os.makedirs(cls_dir, exist_ok=True)
    current = _existing_count(cls_dir)
    if current >= limit:
        print(f" -> Skipping BeejX RedRot: already has {current} images.")
        return 0

    fs = HfFileSystem()
    repo_folder = "datasets/bf369/BeejX-Crop-Disease-Dataset/SugarCane_RedRot"
    files = [
        f for f in fs.ls(repo_folder, detail=False)
        if f.lower().endswith((".jpg", ".jpeg", ".png"))
    ]
    random.Random(42).shuffle(files)

    added = 0
    for remote_path in files:
        if current >= limit:
            break
        rel_path = remote_path.replace("datasets/bf369/BeejX-Crop-Disease-Dataset/", "")
        local_cached = hf_hub_download(
            repo_id="bf369/BeejX-Crop-Disease-Dataset",
            filename=rel_path,
            repo_type="dataset",
        )
        with Image.open(local_cached) as img:
            _save_pil_rgb(img, os.path.join(cls_dir, f"img_{current:05d}.jpg"))
        current += 1
        added += 1

    print(f" -> Added {added} images for {target_cls} from BeejX.")
    return added


def _generate_synthetic_trash(trash_dir: str, start_idx: int, count: int) -> int:
    """Generates dark/night scenes, bokeh lights, skin-tone patches, walls, and noise as hard negatives."""
    rng = np.random.default_rng(123)
    os.makedirs(trash_dir, exist_ok=True)
    idx = start_idx

    for i in range(count):
        kind = i % 4
        if kind == 0:
            # Night scene with dark jacket/sky and bright warm city bokeh dots
            arr = rng.integers(5, 35, size=(256, 256, 3), dtype=np.uint8)
            img = Image.fromarray(arr, mode="RGB")
            draw = ImageDraw.Draw(img)
            for _ in range(int(rng.integers(8, 25))):
                cx, cy = int(rng.integers(10, 246)), int(rng.integers(10, 246))
                r = int(rng.integers(3, 14))
                col = tuple(int(c) for c in rng.integers(160, 255, size=3))
                draw.ellipse((cx - r, cy - r, cx + r, cy + r), fill=col)
            img = img.filter(ImageFilter.GaussianBlur(radius=float(rng.uniform(0.5, 2.0))))
        elif kind == 1:
            # Warm skin-tone / indoor wall / wooden surface color block with subtle texture
            base = np.array([
                rng.integers(110, 210),
                rng.integers(75, 165),
                rng.integers(55, 130),
            ], dtype=np.int16)
            noise = rng.integers(-25, 25, size=(256, 256, 3), dtype=np.int16)
            arr = np.clip(base + noise, 0, 255).astype(np.uint8)
            img = Image.fromarray(arr, mode="RGB")
        elif kind == 2:
            # Flat/dark/blurry pocket frame
            val = int(rng.integers(0, 60))
            arr = np.clip(
                np.full((256, 256, 3), val, dtype=np.int16) + rng.integers(-8, 8, size=(256, 256, 3)),
                0,
                255,
            ).astype(np.uint8)
            img = Image.fromarray(arr, mode="RGB")
        else:
            # Pure random high-frequency static / non-organic geometric blocks
            arr = rng.integers(0, 255, size=(256, 256, 3), dtype=np.uint8)
            img = Image.fromarray(arr, mode="RGB")
            draw = ImageDraw.Draw(img)
            for _ in range(6):
                x0, y0 = int(rng.integers(0, 200)), int(rng.integers(0, 200))
                x1, y1 = x0 + int(rng.integers(20, 80)), y0 + int(rng.integers(20, 80))
                col = tuple(int(c) for c in rng.integers(0, 255, size=3))
                draw.rectangle((x0, y0, x1, y1), fill=col)

        _save_pil_rgb(img, os.path.join(trash_dir, f"syn_trash_{idx:05d}.jpg"))
        idx += 1

    return count


def _build_trash_class(dest: str, target_total: int) -> None:
    from datasets import load_dataset

    trash_dir = os.path.join(dest, "Non_Leaf___Trash")
    os.makedirs(trash_dir, exist_ok=True)
    current = _existing_count(trash_dir)
    if current >= target_total:
        print(f" -> Skipping Non_Leaf___Trash: already has {current} images.")
        return

    human_quota = min(target_total, current + int(target_total * 0.45))
    if current < human_quota:
        print("[CropDoc Data] Loading Bingsu/Human_Action_Recognition for people/selfie/indoor negatives...")
        ds_human = load_dataset("Bingsu/Human_Action_Recognition", split="train").shuffle(seed=42)
        for item in ds_human:
            if current >= human_quota:
                break
            _save_pil_rgb(item["image"], os.path.join(trash_dir, f"human_{current:05d}.jpg"))
            current += 1

    obj_quota = min(target_total, int(target_total * 0.88))
    if current < obj_quota:
        print("[CropDoc Data] Loading johnowhitaker/imagenette2-320 for object/scene negatives...")
        ds_obj = load_dataset("johnowhitaker/imagenette2-320", split="train").shuffle(seed=42)
        for item in ds_obj:
            if current >= obj_quota:
                break
            _save_pil_rgb(item["image"], os.path.join(trash_dir, f"obj_{current:05d}.jpg"))
            current += 1

    remaining = max(0, target_total - current)
    if remaining > 0:
        _generate_synthetic_trash(trash_dir, current, remaining)
        current += remaining

    print(f" -> Non_Leaf___Trash ready with {current} diverse negative images.")


def main():
    parser = argparse.ArgumentParser(description="Download PlantVillage + Indian Crops + Non-Leaf Trash dataset")
    parser.add_argument("--dest", type=str, default="./data/cropdoc_dataset", help="Destination folder")
    parser.add_argument("--limit-per-class", type=int, default=160, help="Max images per crop pathology class")
    parser.add_argument("--trash-limit", type=int, default=1000, help="Total non-leaf trash images")
    args = parser.parse_args()

    os.makedirs(args.dest, exist_ok=True)
    print(f"[CropDoc Data] Destination: {os.path.abspath(args.dest)}")

    with open(REMEDIES_PATH, "r", encoding="utf-8") as f:
        remedies = json.load(f)

    # 1. Full 38-class PlantVillage
    from datasets import load_dataset_builder
    pv_repo = "BrandonFors/Plant-Diseases-PlantVillage-Dataset"
    pv_names = load_dataset_builder(pv_repo).info.features["label"].names
    pv_map = {n: n for n in pv_names if n in remedies}
    _extract_hf_dataset(pv_repo, args.dest, pv_map, args.limit_per_class, split="train")

    # 2. Indian staple & cash crops
    for spec in INDIAN_SOURCE_SPECS:
        _extract_hf_dataset(
            spec["repo"],
            args.dest,
            spec["map"],
            args.limit_per_class,
            label_col=spec["label_col"],
            split=spec["split"],
        )

    # 3. Sugarcane Red Rot from BeejX
    _extract_beejx_sugarcane_redrot(args.dest, args.limit_per_class)

    # 4. Non-Leaf / Trash class
    _build_trash_class(args.dest, args.trash_limit)

    classes = sorted([d for d in os.listdir(args.dest) if os.path.isdir(os.path.join(args.dest, d))])
    total_imgs = sum(_existing_count(os.path.join(args.dest, c)) for c in classes)
    print(f"\n[CropDoc Data] Complete! {total_imgs} images across {len(classes)} classes in {args.dest}.")


if __name__ == "__main__":
    main()
