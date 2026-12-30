"""Live ML inference engine loading the trained Random Forest & K-Means artifacts."""

from __future__ import annotations

import json
import logging
from pathlib import Path
from typing import Any

import joblib
import numpy as np

from app.services.preprocessing import FEATURE_COLUMNS as DEFAULT_FEATURE_COLUMNS

logger = logging.getLogger(__name__)

BACKEND_DIR = Path(__file__).resolve().parent.parent.parent
MODELS_DIR = BACKEND_DIR / "models"
RF_MODEL_PATH = MODELS_DIR / "road_condition_rf.joblib"
KMEANS_MODEL_PATH = MODELS_DIR / "defect_kmeans.joblib"
METADATA_PATH = MODELS_DIR / "model_metadata.json"

SCORING_SOURCE = "ml_rf_kmeans_v1"
DEFAULT_CLASSES = ["Normal", "Mild", "Moderate", "Severe"]

_rf_model: Any | None = None
_kmeans_artifact: dict[str, Any] | None = None
_metadata: dict[str, Any] = {}
_loaded: bool = False


def load_models(force: bool = False) -> dict[str, Any]:
    """Load Random Forest, K-Means, and metadata artifacts from backend/models/."""
    global _rf_model, _kmeans_artifact, _metadata, _loaded

    if _loaded and not force:
        return get_model_info()

    _metadata = {}
    if METADATA_PATH.exists():
        try:
            _metadata = json.loads(METADATA_PATH.read_text(encoding="utf-8"))
        except Exception as exc:
            logger.error("Failed reading model metadata from %s: %s", METADATA_PATH, exc)

    if RF_MODEL_PATH.exists():
        _rf_model = joblib.load(RF_MODEL_PATH)
        logger.info("Loaded Random Forest model from %s", RF_MODEL_PATH)
    else:
        _rf_model = None
        logger.warning("Random Forest model not found at %s", RF_MODEL_PATH)

    if KMEANS_MODEL_PATH.exists():
        _kmeans_artifact = joblib.load(KMEANS_MODEL_PATH)
        logger.info("Loaded K-Means artifact from %s", KMEANS_MODEL_PATH)
    else:
        _kmeans_artifact = None
        logger.warning("K-Means artifact not found at %s", KMEANS_MODEL_PATH)

    _loaded = True
    return get_model_info()


def _ensure_loaded() -> None:
    if not _loaded:
        load_models()


def get_model_info() -> dict[str, Any]:
    """Return status and training metadata for the active ML models."""
    return {
        "scoring_source": SCORING_SOURCE,
        "rf_loaded": _rf_model is not None,
        "kmeans_loaded": _kmeans_artifact is not None,
        "dataset_source": _metadata.get("dataset_source"),
        "trips_used": _metadata.get("trips_used", []),
        "classes": _metadata.get("classes", DEFAULT_CLASSES),
        "feature_columns": _metadata.get("feature_columns", DEFAULT_FEATURE_COLUMNS),
        "sample_windows": _metadata.get("sample_windows"),
        "accuracy": _metadata.get("accuracy"),
        "macro_f1": _metadata.get("macro_f1"),
        "trained_at": _metadata.get("trained_at"),
        "sklearn_version": _metadata.get("sklearn_version"),
    }


def predict_window(features: dict[str, Any]) -> dict[str, Any]:
    """Predict road condition (RF), vibration cluster (K-Means), and defect flag.

    Expects `features` produced by `preprocessing.extract_windows_from_batch`.
    """
    _ensure_loaded()

    if _rf_model is None:
        raise RuntimeError(
            f"Random Forest model is not loaded (expected at {RF_MODEL_PATH}). "
            "Run ml/train_random_forest.py first."
        )

    classes: list[str] = _metadata.get("classes", DEFAULT_CLASSES)
    rf_cols: list[str] = _metadata.get("feature_columns", DEFAULT_FEATURE_COLUMNS)

    # Pass plain numpy ndarray matching training format (avoids sklearn feature-name warnings)
    x_rf = np.array([[float(features.get(col, 0.0)) for col in rf_cols]], dtype=np.float64)
    proba_row = _rf_model.predict_proba(x_rf)[0]

    class_probs: dict[str, float] = {cls: 0.0 for cls in classes}
    for cls_idx, prob in zip(_rf_model.classes_, proba_row):
        idx = int(cls_idx)
        if 0 <= idx < len(classes):
            class_probs[classes[idx]] = round(float(prob), 4)

    condition = max(class_probs.items(), key=lambda item: item[1])[0]
    confidence = float(class_probs[condition])

    # Unsupervised K-Means defect pattern detection
    cluster_id: int | None = None
    cluster_pattern = "Unknown"
    is_high_shock_cluster = False

    if _kmeans_artifact is not None:
        km_pipeline = _kmeans_artifact["pipeline"]
        km_cols: list[str] = _kmeans_artifact["feature_columns"]
        label_map: dict[int, str] = _kmeans_artifact["cluster_label_map"]
        defect_cid = int(_kmeans_artifact["defect_cluster_id"])

        x_km = np.array([[float(features.get(col, 0.0)) for col in km_cols]], dtype=np.float64)
        pred_cid = int(km_pipeline.predict(x_km)[0])
        cluster_id = pred_cid
        cluster_pattern = label_map.get(pred_cid, label_map.get(str(pred_cid), "Unknown"))  # type: ignore[arg-type]
        is_high_shock_cluster = pred_cid == defect_cid

    spike_count = int(features.get("spike_count", 0))
    is_defect_window = (
        condition == "Severe"
        or (is_high_shock_cluster and condition in ("Moderate", "Severe"))
        or (condition == "Moderate" and spike_count >= 3)
        or (is_high_shock_cluster and spike_count >= 4)
    )

    return {
        "condition": condition,
        "confidence": round(confidence, 4),
        "class_probs": class_probs,
        "cluster_id": cluster_id,
        "cluster_pattern": cluster_pattern,
        "is_defect_window": bool(is_defect_window),
        "scoring_source": SCORING_SOURCE,
    }
