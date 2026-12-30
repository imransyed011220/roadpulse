"""Train and evaluate the RoadPulse Random Forest classifier on real PVS journeys.

Loads all `ml/data/raw/journey_*.csv` files, extracts features via `ml.features`,
overwrites `ml/data/road_features.csv`, performs trip-grouped leakage-free evaluation
(GroupShuffleSplit + StratifiedGroupKFold CV), benchmarks HistGradientBoostingClassifier,
exports Review-2-ready PNG charts, and saves model artifacts for Phase 4 FastAPI.

Usage:
    python ml/train_random_forest.py
"""

from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

import joblib
import numpy as np
import pandas as pd
import sklearn
from sklearn.ensemble import HistGradientBoostingClassifier, RandomForestClassifier
from sklearn.metrics import (
    accuracy_score,
    classification_report,
    confusion_matrix,
    f1_score,
)
from sklearn.model_selection import (
    GroupShuffleSplit,
    StratifiedGroupKFold,
    train_test_split,
)

REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from ml.features import CLASSES, CLASS_TO_IDX, FEATURE_COLUMNS, extract_window_features

DEFAULT_INPUT_DIR = REPO_ROOT / "ml" / "data" / "raw"
FEATURES_OUTPUT_PATH = REPO_ROOT / "ml" / "data" / "road_features.csv"
MODELS_DIR = REPO_ROOT / "backend" / "models"
REPORTS_DIR = REPO_ROOT / "ml" / "reports"
MODEL_OUTPUT_PATH = MODELS_DIR / "road_condition_rf.joblib"
METADATA_OUTPUT_PATH = MODELS_DIR / "model_metadata.json"


def _save_plots(
    cm: np.ndarray,
    present_classes: list[str],
    importances: np.ndarray,
    feature_names: list[str],
) -> None:
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    REPORTS_DIR.mkdir(parents=True, exist_ok=True)

    # 1. Confusion Matrix
    fig, ax = plt.subplots(figsize=(7.2, 6.0), dpi=200)
    im = ax.imshow(cm, interpolation="nearest", cmap="Blues")
    fig.colorbar(im, ax=ax, fraction=0.046, pad=0.04)
    ax.set(
        xticks=np.arange(len(present_classes)),
        yticks=np.arange(len(present_classes)),
        xticklabels=present_classes,
        yticklabels=present_classes,
        xlabel="Predicted Condition",
        ylabel="True Condition",
        title="RoadPulse — Random Forest Confusion Matrix (PVS Real Trips)",
    )
    plt.setp(ax.get_xticklabels(), rotation=25, ha="right", rotation_mode="anchor")

    thresh = cm.max() / 2.0 if cm.size > 0 else 0.0
    for i in range(cm.shape[0]):
        for j in range(cm.shape[1]):
            ax.text(
                j,
                i,
                format(int(cm[i, j]), "d"),
                ha="center",
                va="center",
                color="white" if cm[i, j] > thresh else "#111827",
                fontsize=11,
                fontweight="bold",
            )
    fig.tight_layout()
    cm_path = REPORTS_DIR / "confusion_matrix.png"
    fig.savefig(cm_path, dpi=200)
    plt.close(fig)
    print(f"Saved chart -> {cm_path.relative_to(REPO_ROOT)}")

    # 2. Feature Importance
    order = np.argsort(importances)
    fig, ax = plt.subplots(figsize=(8.0, 5.5), dpi=200)
    y_pos = np.arange(len(order))
    ax.barh(y_pos, importances[order], color="#1d4ed8", edgecolor="#1e3a8a")
    ax.set_yticks(y_pos)
    ax.set_yticklabels([feature_names[idx] for idx in order])
    ax.set_xlabel("Gini Importance")
    ax.set_title("RoadPulse — Random Forest Feature Importance (PVS Real Trips)")
    ax.grid(axis="x", linestyle="--", alpha=0.4)
    fig.tight_layout()
    fi_path = REPORTS_DIR / "feature_importance.png"
    fig.savefig(fi_path, dpi=200)
    plt.close(fig)
    print(f"Saved chart -> {fi_path.relative_to(REPO_ROOT)}")


def train(input_dir: Path, allow_stationary: bool) -> int:
    csv_files = sorted(input_dir.glob("journey_*.csv"))
    if not csv_files:
        raise FileNotFoundError(
            f"No journey_*.csv files found in {input_dir}. "
            "Run ml/prepare_pvs_dataset.py first."
        )

    raw_frames: list[pd.DataFrame] = []
    trips_used: list[str] = []
    for path in csv_files:
        trip_id = path.stem.replace("journey_", "")
        frame = pd.read_csv(path)
        frame["journey_id"] = trip_id
        raw_frames.append(frame)
        trips_used.append(trip_id)
        print(f"Loaded {len(frame):>6} rows from {path.relative_to(REPO_ROOT)} (trip={trip_id})")

    raw_df = pd.concat(raw_frames, ignore_index=True)

    df = extract_window_features(
        raw_df,
        window_sec=3.0,
        overlap=0.5,
        min_samples=15,
        min_speed_kmh=5.0,
        filter_stationary=not allow_stationary,
    )
    df = df[df["label"].isin(CLASSES)].dropna(subset=FEATURE_COLUMNS).reset_index(drop=True)
    if len(df) < 10:
        raise ValueError(f"Too few valid windows extracted ({len(df)}).")

    # Always overwrite road_features.csv with fresh extraction
    FEATURES_OUTPUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    df.to_csv(FEATURES_OUTPUT_PATH, index=False)
    print(f"\nOverwrote feature dataset -> {FEATURES_OUTPUT_PATH.relative_to(REPO_ROOT)}")

    X = df[FEATURE_COLUMNS].to_numpy(dtype=np.float64)
    y = df["label"].map(CLASS_TO_IDX).to_numpy(dtype=np.int64)
    groups = df["journey_id"].astype(str).to_numpy()
    n_trips = int(df["journey_id"].nunique())

    present_indices = sorted(np.unique(y).tolist())
    present_classes = [CLASSES[i] for i in present_indices]

    if n_trips >= 2:
        # Hold out 1 full trip (or ~25-33% of trips) so test roads are completely unseen
        test_size = 0.33 if n_trips <= 3 else 0.25
        gss = GroupShuffleSplit(n_splits=1, test_size=test_size, random_state=42)
        train_idx, test_idx = next(gss.split(X, y, groups=groups))
        train_trips = sorted(np.unique(groups[train_idx]).tolist())
        test_trips = sorted(np.unique(groups[test_idx]).tolist())
        print(
            f"\nUsing trip-grouped leakage-free split (n_trips={n_trips}): "
            f"train={train_trips} ({len(train_idx)} windows), "
            f"test={test_trips} ({len(test_idx)} windows)"
        )
    else:
        print("\n" + "=" * 72)
        print("WARNING: Only 1 trip found! Falling back to stratified random split.")
        print("=" * 72 + "\n")
        train_idx, test_idx = train_test_split(
            np.arange(len(df)),
            test_size=0.2,
            stratify=y,
            random_state=42,
        )

    X_train, X_test = X[train_idx], X[test_idx]
    y_train, y_test = y[train_idx], y[test_idx]

    # 1. Primary Model: Random Forest
    rf_model = RandomForestClassifier(
        n_estimators=200,
        max_depth=14,
        min_samples_leaf=2,
        class_weight="balanced",
        random_state=42,
        n_jobs=-1,
    )
    rf_model.fit(X_train, y_train)
    rf_pred = rf_model.predict(X_test)

    rf_acc = float(accuracy_score(y_test, rf_pred))
    rf_macro_f1 = float(f1_score(y_test, rf_pred, average="macro", zero_division=0))
    rf_weighted_f1 = float(f1_score(y_test, rf_pred, average="weighted", zero_division=0))

    # 2. Benchmark: HistGradientBoostingClassifier on exact same split
    hgb_model = HistGradientBoostingClassifier(random_state=42)
    hgb_model.fit(X_train, y_train)
    hgb_pred = hgb_model.predict(X_test)

    hgb_acc = float(accuracy_score(y_test, hgb_pred))
    hgb_macro_f1 = float(f1_score(y_test, hgb_pred, average="macro", zero_division=0))
    hgb_weighted_f1 = float(f1_score(y_test, hgb_pred, average="weighted", zero_division=0))

    print("\n=== Unseen-Trip Holdout Comparison ===")
    print(f"{'Model':<32} {'Accuracy':>10} {'Macro-F1':>10} {'Weighted-F1':>12}")
    print("-" * 68)
    print(f"{'RandomForestClassifier':<32} {rf_acc:>10.4f} {rf_macro_f1:>10.4f} {rf_weighted_f1:>12.4f}")
    print(f"{'HistGradientBoostingClassifier':<32} {hgb_acc:>10.4f} {hgb_macro_f1:>10.4f} {hgb_weighted_f1:>12.4f}")

    # Trip-grouped cross-validation
    if n_trips >= 2:
        n_splits = min(5, n_trips)
        sgkf = StratifiedGroupKFold(n_splits=n_splits)
        cv_accs: list[float] = []
        cv_f1s: list[float] = []
        for fold, (tr_i, va_i) in enumerate(sgkf.split(X, y, groups=groups), start=1):
            fold_model = RandomForestClassifier(
                n_estimators=200,
                max_depth=14,
                min_samples_leaf=2,
                class_weight="balanced",
                random_state=42,
                n_jobs=-1,
            )
            fold_model.fit(X[tr_i], y[tr_i])
            fold_pred = fold_model.predict(X[va_i])
            fa = float(accuracy_score(y[va_i], fold_pred))
            ff = float(f1_score(y[va_i], fold_pred, average="macro", zero_division=0))
            cv_accs.append(fa)
            cv_f1s.append(ff)
            va_trips = sorted(np.unique(groups[va_i]).tolist())
            print(f"  CV Fold {fold} (held out {va_trips}): Acc={fa:.4f}, Macro-F1={ff:.4f}")
        print(
            f"\n=== {n_splits}-Fold StratifiedGroupKFold CV Summary (Random Forest) ===\n"
            f"Accuracy : {np.mean(cv_accs):.4f} +/- {np.std(cv_accs):.4f}\n"
            f"Macro-F1 : {np.mean(cv_f1s):.4f} +/- {np.std(cv_f1s):.4f}"
        )

    print("\n=== Random Forest Classification Report (Holdout Trip) ===")
    print(
        classification_report(
            y_test,
            rf_pred,
            labels=present_indices,
            target_names=present_classes,
            zero_division=0,
        )
    )

    cm = confusion_matrix(y_test, rf_pred, labels=present_indices)
    print("=== Confusion Matrix (rows=true, cols=predicted) ===")
    print(present_classes)
    print(cm)

    _save_plots(cm, present_classes, rf_model.feature_importances_, FEATURE_COLUMNS)

    MODELS_DIR.mkdir(parents=True, exist_ok=True)
    joblib.dump(rf_model, MODEL_OUTPUT_PATH)

    metadata = {
        "dataset_source": "pvs_real",
        "trips_used": trips_used,
        "feature_columns": FEATURE_COLUMNS,
        "classes": CLASSES,
        "sample_windows": int(len(df)),
        "accuracy": round(rf_acc, 4),
        "macro_f1": round(rf_macro_f1, 4),
        "trained_at": datetime.now(timezone.utc).isoformat(),
        "sklearn_version": sklearn.__version__,
    }
    METADATA_OUTPUT_PATH.write_text(json.dumps(metadata, indent=2), encoding="utf-8")

    print(f"\nSaved model    -> {MODEL_OUTPUT_PATH.relative_to(REPO_ROOT)}")
    print(f"Saved metadata -> {METADATA_OUTPUT_PATH.relative_to(REPO_ROOT)}")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Train RoadPulse Random Forest classifier on real PVS journey CSVs."
    )
    parser.add_argument(
        "--input-dir",
        type=Path,
        default=DEFAULT_INPUT_DIR,
        help="Directory containing journey_*.csv files (default: ml/data/raw).",
    )
    parser.add_argument(
        "--allow-stationary",
        action="store_true",
        help="Include stationary (< 5 km/h) windows.",
    )
    args = parser.parse_args()
    return train(args.input_dir, args.allow_stationary)


if __name__ == "__main__":
    sys.exit(main())
