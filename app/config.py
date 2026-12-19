import csv
import os
from typing import Dict, Optional

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR = os.path.join(BASE_DIR, "data")
RUNTIME_DIR = os.path.join(DATA_DIR, "runtime")
UPLOAD_DIR = os.path.join(RUNTIME_DIR, "uploads")
STATIC_DIR = os.path.join(BASE_DIR, "app", "static")

USD_TO_INR = 86.5  # Approximate 2026 USD/INR rate for cost analysis display

# Pricing table (USD per 1M tokens) — internal backend billing calculations only.
# UI displays plain tier names without exposing vendor/model identifiers.
MODEL_PRICING: Dict[str, Dict] = {
    "apac.amazon.nova-lite-v1:0": {
        "label": "Economy",
        "description": "Lowest cost for city-wide scale",
        "input_per_m": 0.071,
        "output_per_m": 0.284,
        "tier": "Economy",
        "avg_in_30bay": 2400,
        "avg_out_30bay": 470,
    },
    "moonshotai.kimi-k2.5": {
        "label": "Balanced (Recommended)",
        "description": "Fast, high accuracy & low cost",
        "input_per_m": 0.60,
        "output_per_m": 3.00,
        "tier": "Balanced",
        "avg_in_30bay": 1400,
        "avg_out_30bay": 350,
    },
    "apac.amazon.nova-pro-v1:0": {
        "label": "High Accuracy",
        "description": "Extra resilience for rain & heavy shadows",
        "input_per_m": 0.94,
        "output_per_m": 3.76,
        "tier": "High Accuracy",
        "avg_in_30bay": 2520,
        "avg_out_30bay": 525,
    },
    "global.moonshotai.kimi-k3.1": {
        "label": "Ultra Precision",
        "description": "Deep verification for complex scenes",
        "input_per_m": 4.00,
        "output_per_m": 20.00,
        "tier": "Ultra Precision",
        "avg_in_30bay": 1800,
        "avg_out_30bay": 2200,
    },
}


def _load_dotenv() -> None:
    env_path = os.path.join(BASE_DIR, ".env")
    if not os.path.exists(env_path):
        return
    with open(env_path, "r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            k = k.strip()
            v = v.strip().strip('"').strip("'")
            if k and k not in os.environ:
                os.environ[k] = v


_load_dotenv()


def get_aws_region() -> str:
    return os.environ.get("AWS_REGION", "ap-south-1").strip() or "ap-south-1"


def get_bedrock_model_id() -> str:
    return os.environ.get("BEDROCK_MODEL_ID", "moonshotai.kimi-k2.5").strip()


def get_scan_interval() -> int:
    try:
        return max(10, int(os.environ.get("SCAN_INTERVAL_SECONDS", "60")))
    except ValueError:
        return 60


def get_motion_threshold() -> float:
    try:
        return max(0.0, float(os.environ.get("MOTION_DIFF_THRESHOLD", "0.0")))
    except ValueError:
        return 0.0


def load_bedrock_api_key() -> Optional[str]:
    """Load Bedrock bearer token from env or local CSV without ever logging it."""
    env_key = os.environ.get("AWS_BEARER_TOKEN_BEDROCK", "").strip()
    if env_key:
        return env_key

    csv_rel = os.environ.get("BEDROCK_KEY_CSV", "bedrock-long-term-api-key.csv").strip()
    csv_path = csv_rel if os.path.isabs(csv_rel) else os.path.join(BASE_DIR, csv_rel)
    if os.path.exists(csv_path):
        with open(csv_path, "r", encoding="utf-8-sig", newline="") as f:
            rows = list(csv.reader(f))
            if len(rows) >= 2 and len(rows[1]) >= 2:
                val = rows[1][1].strip()
                if val:
                    return val
    return None


def estimate_cost_usd(model_id: str, input_tokens: int, output_tokens: int) -> float:
    pricing = MODEL_PRICING.get(model_id)
    if not pricing:
        pricing = {"input_per_m": 1.10, "output_per_m": 5.50}
    return (input_tokens * pricing["input_per_m"] + output_tokens * pricing["output_per_m"]) / 1_000_000.0


def ensure_dirs() -> None:
    os.makedirs(RUNTIME_DIR, exist_ok=True)
    os.makedirs(UPLOAD_DIR, exist_ok=True)
