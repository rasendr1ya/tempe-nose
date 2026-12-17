"""
Train and export SVM models for E-Nose Tempe fermentation phase classification.

Produces:
  dashboard/src/svm_model.json
    - primary model : Linear SVM on 8 features (V + delta_v for MQ-3, MQ-135, MQ-2, MQ-137)
    - fallback model: RBF SVM on 4 features (V only, used if baseline/delta_v is unavailable)
    - honest 5-fold GroupKFold (by session_id) evaluation metrics & confusion matrix

Usage:
  python ml/train_svm.py
"""

from __future__ import annotations

import json
import sqlite3
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.metrics import accuracy_score, classification_report, confusion_matrix, f1_score
from sklearn.model_selection import GroupKFold, cross_val_predict
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler
from sklearn.svm import SVC

ROOT = Path(__file__).resolve().parent.parent
DB_PATH = ROOT / "dashboard" / "data" / "enose.db"
OUT_PATH = ROOT / "dashboard" / "src" / "svm_model.json"

V_COLS = ["mq3", "mq135", "mq2", "mq137"]
DV_COLS = ["mq3_dv", "mq135_dv", "mq2_dv", "mq137_dv"]
ALL_COLS = V_COLS + DV_COLS
MIN_VALID_MQ2_V = 1.8  # Filter out sessions #43-#46 where MQ-2 dropped/disconnected


def load_clean_dataset(db_path: Path) -> tuple[pd.DataFrame, list[int]]:
    conn = sqlite3.connect(str(db_path))
    raw = pd.read_sql_query(
        """
        SELECT r.id AS reading_id, r.session_id, s.fermentation_phase,
               rv.sensor_key, rv.value, rv.delta_v
        FROM readings r
        JOIN sessions s ON s.id = r.session_id
        JOIN reading_values rv ON rv.reading_id = r.id
        WHERE r.stage = 'sampling'
          AND rv.sensor_key IN ('mq3', 'mq135', 'mq2', 'mq137')
        """,
        conn,
    )
    conn.close()

    piv_v = raw.pivot_table(
        index=["reading_id", "session_id", "fermentation_phase"],
        columns="sensor_key",
        values="value",
    ).reset_index()
    piv_d = raw.pivot_table(
        index=["reading_id"],
        columns="sensor_key",
        values="delta_v",
    ).reset_index()
    piv_d.columns = ["reading_id"] + [f"{c}_dv" for c in piv_d.columns[1:]]
    df = piv_v.merge(piv_d, on="reading_id").dropna(subset=ALL_COLS)

    sess_mq2 = df.groupby("session_id")["mq2"].mean()
    excluded_sessions = [int(sid) for sid in sess_mq2[sess_mq2 < MIN_VALID_MQ2_V].index.tolist()]
    clean_df = df[~df["session_id"].isin(excluded_sessions)].copy()
    return clean_df, excluded_sessions


def evaluate_model(pipe, X: np.ndarray, y: np.ndarray, groups: np.ndarray, classes: list[str]) -> dict:
    gkf = GroupKFold(n_splits=5)
    preds = cross_val_predict(pipe, X, y, cv=gkf, groups=groups)
    row_acc = float(accuracy_score(y, preds))
    macro_f1 = float(f1_score(y, preds, average="macro"))
    cm = confusion_matrix(y, preds, labels=classes).tolist()

    tmp = pd.DataFrame({"sid": groups, "y": y, "p": preds})
    sess_true = tmp.groupby("sid")["y"].first()
    sess_pred = tmp.groupby("sid")["p"].agg(lambda s: s.mode()[0])
    sess_acc = float((sess_pred == sess_true).mean())

    return {
        "cv_method": "5-fold GroupKFold (by session_id)",
        "row_accuracy": round(row_acc, 4),
        "macro_f1": round(macro_f1, 4),
        "session_vote_accuracy": round(sess_acc, 4),
        "classes": classes,
        "confusion_matrix": cm,
        "report": classification_report(y, preds, labels=classes, output_dict=False),
    }


def export_linear_svm(pipe, features: list[str]) -> dict:
    scaler: StandardScaler = pipe.named_steps["standardscaler"]
    svc: SVC = pipe.named_steps["svc"]
    return {
        "kernel": "linear",
        "features": features,
        "classes": [str(c) for c in svc.classes_.tolist()],
        "scaler": {
            "mean": [round(float(x), 8) for x in scaler.mean_.tolist()],
            "scale": [round(float(x), 8) for x in scaler.scale_.tolist()],
        },
        "coef": [[round(float(v), 8) for v in row] for row in svc.coef_.tolist()],
        "intercept": [round(float(x), 8) for x in svc.intercept_.tolist()],
    }


def export_rbf_svm(pipe, features: list[str]) -> dict:
    scaler: StandardScaler = pipe.named_steps["standardscaler"]
    svc: SVC = pipe.named_steps["svc"]
    return {
        "kernel": "rbf",
        "features": features,
        "classes": [str(c) for c in svc.classes_.tolist()],
        "gamma": round(float(svc._gamma), 10),
        "scaler": {
            "mean": [round(float(x), 8) for x in scaler.mean_.tolist()],
            "scale": [round(float(x), 8) for x in scaler.scale_.tolist()],
        },
        "n_support": [int(x) for x in svc.n_support_.tolist()],
        "support_vectors": [[round(float(v), 6) for v in row] for row in svc.support_vectors_.tolist()],
        "dual_coef": [[round(float(v), 8) for v in row] for row in svc.dual_coef_.tolist()],
        "intercept": [round(float(x), 8) for x in svc.intercept_.tolist()],
    }


def main() -> None:
    df, excluded_sessions = load_clean_dataset(DB_PATH)
    y = df["fermentation_phase"].to_numpy(dtype=str)
    groups = df["session_id"].to_numpy(dtype=int)
    classes = sorted(df["fermentation_phase"].unique().tolist())

    X_all = df[ALL_COLS].to_numpy(dtype=float)
    X_v = df[V_COLS].to_numpy(dtype=float)

    pipe_primary = make_pipeline(StandardScaler(), SVC(kernel="linear", C=1.0))
    pipe_fallback = make_pipeline(StandardScaler(), SVC(kernel="rbf", C=1.0, gamma="scale"))

    eval_primary = evaluate_model(pipe_primary, X_all, y, groups, classes)
    eval_fallback = evaluate_model(pipe_fallback, X_v, y, groups, classes)

    pipe_primary.fit(X_all, y)
    pipe_fallback.fit(X_v, y)

    phase_counts = {
        str(k): int(v) for k, v in df.groupby("fermentation_phase")["session_id"].nunique().items()
    }

    artifact = {
        "version": 1,
        "trained_at": datetime.now(timezone.utc).isoformat(),
        "dataset": {
            "total_sampling_rows": int(len(df)),
            "total_sessions": int(df["session_id"].nunique()),
            "sessions_per_phase": phase_counts,
            "excluded_anomaly_sessions": excluded_sessions,
            "exclusion_rule": f"session mean MQ-2 < {MIN_VALID_MQ2_V}V",
        },
        "primary_v_dv": {
            **export_linear_svm(pipe_primary, ALL_COLS),
            "metrics": {k: v for k, v in eval_primary.items() if k != "report"},
        },
        "fallback_v_only": {
            **export_rbf_svm(pipe_fallback, V_COLS),
            "metrics": {k: v for k, v in eval_fallback.items() if k != "report"},
        },
    }

    OUT_PATH.write_text(json.dumps(artifact, indent=2), encoding="utf-8")

    print(f"Saved SVM model -> {OUT_PATH} ({OUT_PATH.stat().st_size:,} bytes)")
    print(f"Dataset: {len(df)} rows, {df['session_id'].nunique()} sessions (excluded: {excluded_sessions})")
    print(f"\n=== PRIMARY: Linear SVM (V + dV, 8 features) ===")
    print(f"Row Acc: {eval_primary['row_accuracy']*100:.1f}% | Macro F1: {eval_primary['macro_f1']*100:.1f}% | Session Vote: {eval_primary['session_vote_accuracy']*100:.1f}%")
    print("Confusion Matrix (rows=true, cols=pred):", classes)
    for cls_name, row in zip(classes, eval_primary["confusion_matrix"]):
        print(f"  {cls_name:20s}: {row}")
    print(eval_primary["report"])

    print(f"=== FALLBACK: RBF SVM (V only, 4 features) ===")
    print(f"Row Acc: {eval_fallback['row_accuracy']*100:.1f}% | Macro F1: {eval_fallback['macro_f1']*100:.1f}% | Session Vote: {eval_fallback['session_vote_accuracy']*100:.1f}%")


if __name__ == "__main__":
    main()
