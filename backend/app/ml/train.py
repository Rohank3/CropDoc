"""
CropDoc - Local PyTorch Model Training & Fine-Tuning Pipeline
Trains EfficientNet-B0 (or MobileNetV2) with stratified train/val split,
clean validation transforms, class-balanced loss, AMP mixed precision, and ONNX export.
"""

import argparse
import os
import random
import sys
import time
from collections import Counter, defaultdict
from typing import List, Tuple

import torch
import torch.nn as nn
from torch.utils.data import DataLoader, Dataset
from torchvision import datasets, models, transforms

# Ensure backend root is on sys.path
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..")))

TRASH_CLASS_NAME = "Non_Leaf___Trash"


class TransformSubset(Dataset):
    """Applies a distinct transform to a subset of an ImageFolder dataset."""

    def __init__(self, samples: List[Tuple[str, int]], transform=None):
        self.samples = samples
        self.transform = transform
        self.loader = datasets.folder.default_loader

    def __len__(self) -> int:
        return len(self.samples)

    def __getitem__(self, idx: int):
        path, target = self.samples[idx]
        img = self.loader(path)
        if self.transform is not None:
            img = self.transform(img)
        return img, target


def parse_args():
    parser = argparse.ArgumentParser(description="Train CropDoc vision model on Plant Pathology + Trash Dataset")
    parser.add_argument("--data-dir", type=str, default="./data/cropdoc_dataset", help="Root directory containing class folders")
    parser.add_argument("--output-dir", type=str, default="./models", help="Directory where trained checkpoints are saved")
    parser.add_argument("--arch", type=str, default="efficientnet_b0", choices=["efficientnet_b0", "mobilenet_v2"], help="Backbone architecture")
    parser.add_argument("--epochs", type=int, default=12, help="Number of training epochs")
    parser.add_argument("--batch-size", type=int, default=64, help="Batch size for training")
    parser.add_argument("--lr", type=float, default=1.5e-3, help="Initial learning rate")
    parser.add_argument("--val-split", type=float, default=0.2, help="Fraction of data reserved for validation")
    parser.add_argument("--device", type=str, default="auto", choices=["auto", "cuda", "mps", "cpu"], help="Accelerator")
    return parser.parse_args()


def get_device(device_arg: str) -> torch.device:
    if device_arg == "cuda" and torch.cuda.is_available():
        return torch.device("cuda")
    if device_arg == "mps" and hasattr(torch.backends, "mps") and torch.backends.mps.is_available():
        return torch.device("mps")
    if device_arg == "cpu":
        return torch.device("cpu")
    if torch.cuda.is_available():
        return torch.device("cuda")
    if hasattr(torch.backends, "mps") and torch.backends.mps.is_available():
        return torch.device("mps")
    return torch.device("cpu")


def stratified_split(
    samples: List[Tuple[str, int]], val_split: float, seed: int = 42
) -> Tuple[List[Tuple[str, int]], List[Tuple[str, int]]]:
    by_class = defaultdict(list)
    for item in samples:
        by_class[item[1]].append(item)

    rng = random.Random(seed)
    train_samples: List[Tuple[str, int]] = []
    val_samples: List[Tuple[str, int]] = []
    for cls_idx in sorted(by_class.keys()):
        cls_items = list(by_class[cls_idx])
        rng.shuffle(cls_items)
        val_n = max(1, int(len(cls_items) * val_split)) if len(cls_items) > 1 else 0
        val_samples.extend(cls_items[:val_n])
        train_samples.extend(cls_items[val_n:])

    return train_samples, val_samples


def build_model(arch: str, num_classes: int) -> nn.Module:
    if arch == "efficientnet_b0":
        model = models.efficientnet_b0(weights=models.EfficientNet_B0_Weights.DEFAULT)
        in_features = model.classifier[1].in_features
        model.classifier[1] = nn.Sequential(
            nn.Dropout(p=0.25),
            nn.Linear(in_features, num_classes),
        )
        return model

    model = models.mobilenet_v2(weights=models.MobileNet_V2_Weights.DEFAULT)
    in_features = model.classifier[1].in_features
    model.classifier[1] = nn.Sequential(
        nn.Dropout(p=0.2),
        nn.Linear(in_features, num_classes),
    )
    return model


def main():
    args = parse_args()
    device = get_device(args.device)
    dev_label = torch.cuda.get_device_name(0) if device.type == "cuda" else device.type.upper()
    print(f"[CropDoc ML] Architecture: {args.arch} | Device: {device} ({dev_label})")

    if not os.path.exists(args.data_dir):
        print(f"[Error] Dataset directory '{args.data_dir}' not found. Run download_data.py first.")
        sys.exit(1)

    os.makedirs(args.output_dir, exist_ok=True)

    train_transform = transforms.Compose([
        transforms.RandomResizedCrop(224, scale=(0.7, 1.0)),
        transforms.RandomHorizontalFlip(p=0.5),
        transforms.RandomVerticalFlip(p=0.3),
        transforms.RandomRotation(degrees=20),
        transforms.ColorJitter(brightness=0.2, contrast=0.2, saturation=0.2, hue=0.04),
        transforms.ToTensor(),
        transforms.Normalize(mean=[0.485, 0.456, 0.406], std=[0.229, 0.224, 0.225]),
    ])

    val_transform = transforms.Compose([
        transforms.Resize(256),
        transforms.CenterCrop(224),
        transforms.ToTensor(),
        transforms.Normalize(mean=[0.485, 0.456, 0.406], std=[0.229, 0.224, 0.225]),
    ])

    raw_folder = datasets.ImageFolder(root=args.data_dir)
    class_names = raw_folder.classes
    num_classes = len(class_names)
    train_samples, val_samples = stratified_split(raw_folder.samples, args.val_split)
    print(f"[CropDoc ML] {len(raw_folder.samples)} images across {num_classes} classes (train={len(train_samples)}, val={len(val_samples)}).")

    train_ds = TransformSubset(train_samples, transform=train_transform)
    val_ds = TransformSubset(val_samples, transform=val_transform)

    pin_mem = device.type == "cuda"
    workers = 4 if os.name == "nt" and pin_mem else 0
    train_loader = DataLoader(
        train_ds,
        batch_size=args.batch_size,
        shuffle=True,
        num_workers=workers,
        pin_memory=pin_mem,
        persistent_workers=workers > 0,
    )
    val_loader = DataLoader(
        val_ds,
        batch_size=args.batch_size,
        shuffle=False,
        num_workers=workers,
        pin_memory=pin_mem,
        persistent_workers=workers > 0,
    )

    # Inverse sqrt class weights to keep Trash (~1000 imgs) and crop classes (~160 imgs) balanced
    counts = Counter(target for _, target in train_samples)
    raw_weights = torch.tensor(
        [1.0 / (max(1, counts[i]) ** 0.5) for i in range(num_classes)],
        dtype=torch.float32,
        device=device,
    )
    class_weights = raw_weights / raw_weights.mean()

    model = build_model(args.arch, num_classes).to(device)
    for param in model.features.parameters():
        param.requires_grad = False

    criterion = nn.CrossEntropyLoss(weight=class_weights, label_smoothing=0.05)
    optimizer = torch.optim.AdamW(model.classifier.parameters(), lr=args.lr, weight_decay=1e-4)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, T_max=max(1, args.epochs))
    use_amp = device.type == "cuda"
    scaler = torch.amp.GradScaler("cuda", enabled=use_amp)

    ckpt_filename = f"cropdoc_{args.arch}.pth"
    checkpoint_path = os.path.join(args.output_dir, ckpt_filename)
    best_val_acc = 0.0
    trash_idx = class_names.index(TRASH_CLASS_NAME) if TRASH_CLASS_NAME in class_names else None

    for epoch in range(1, args.epochs + 1):
        start_time = time.time()

        if epoch == 2:
            print("[CropDoc ML] Unfreezing full backbone for end-to-end fine-tuning...")
            for param in model.features.parameters():
                param.requires_grad = True
            optimizer = torch.optim.AdamW(model.parameters(), lr=args.lr * 0.25, weight_decay=1e-4)
            scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(
                optimizer, T_max=max(1, args.epochs - 1)
            )

        model.train()
        train_loss = 0.0
        train_correct = 0
        total_train = 0

        for images, labels in train_loader:
            images, labels = images.to(device, non_blocking=pin_mem), labels.to(device, non_blocking=pin_mem)
            optimizer.zero_grad(set_to_none=True)
            with torch.amp.autocast("cuda", enabled=use_amp):
                outputs = model(images)
                loss = criterion(outputs, labels)
            scaler.scale(loss).backward()
            scaler.step(optimizer)
            scaler.update()

            train_loss += loss.item() * images.size(0)
            preds = outputs.argmax(dim=1)
            train_correct += (preds == labels).sum().item()
            total_train += images.size(0)

        scheduler.step()
        epoch_train_loss = train_loss / max(1, total_train)
        epoch_train_acc = (train_correct / max(1, total_train)) * 100.0

        model.eval()
        val_loss = 0.0
        val_correct = 0
        total_val = 0
        trash_correct = 0
        trash_total = 0

        with torch.no_grad():
            for images, labels in val_loader:
                images, labels = images.to(device, non_blocking=pin_mem), labels.to(device, non_blocking=pin_mem)
                with torch.amp.autocast("cuda", enabled=use_amp):
                    outputs = model(images)
                    loss = criterion(outputs, labels)
                val_loss += loss.item() * images.size(0)
                preds = outputs.argmax(dim=1)
                val_correct += (preds == labels).sum().item()
                total_val += images.size(0)

                if trash_idx is not None:
                    mask = labels == trash_idx
                    trash_total += int(mask.sum().item())
                    trash_correct += int((preds[mask] == trash_idx).sum().item())

        epoch_val_loss = val_loss / max(1, total_val)
        epoch_val_acc = (val_correct / max(1, total_val)) * 100.0
        trash_recall = (trash_correct / max(1, trash_total)) * 100.0 if trash_total > 0 else 0.0
        elapsed = time.time() - start_time

        print(
            f"Epoch {epoch:02d}/{args.epochs:02d} [{elapsed:.1f}s] - "
            f"Train Loss: {epoch_train_loss:.4f}, Acc: {epoch_train_acc:.2f}% | "
            f"Val Loss: {epoch_val_loss:.4f}, Acc: {epoch_val_acc:.2f}% | "
            f"Trash Recall: {trash_recall:.1f}%",
            flush=True,
        )

        if epoch_val_acc > best_val_acc or epoch == 1:
            best_val_acc = max(best_val_acc, epoch_val_acc)
            torch.save({
                "epoch": epoch,
                "arch": args.arch,
                "model_state_dict": model.state_dict(),
                "val_acc": best_val_acc,
                "trash_recall": trash_recall,
                "trash_class": TRASH_CLASS_NAME if trash_idx is not None else None,
                "classes": class_names,
            }, checkpoint_path)
            print(f" -> Checkpoint saved (Val Acc: {best_val_acc:.2f}%) to {checkpoint_path}")

    print(f"\n[CropDoc ML] Training complete! Best Val Accuracy: {best_val_acc:.2f}% -> {checkpoint_path}")


if __name__ == "__main__":
    main()
