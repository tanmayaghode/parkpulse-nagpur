"""Benchmark active Amazon Bedrock vision models against official PKLot ground truth."""
import json
import os
import sys
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from app.bedrock_vision import classify_calibrated_bays
from app.config import MODEL_PRICING, USD_TO_INR

MODELS_TO_TEST = [
    ("apac.amazon.nova-pro-v1:0", "som"),
    ("apac.amazon.nova-lite-v1:0", "som"),
    ("global.amazon.nova-2-lite-v1:0", "som"),
    ("mistral.mistral-large-3-675b-instruct", "som"),
    ("mistral.ministral-3-14b-instruct", "som"),
    ("apac.amazon.nova-pro-v1:0", "contact_sheet"),
    ("apac.amazon.nova-lite-v1:0", "contact_sheet"),
]

# Representative diverse test frames (cloudy, sunny rush, heavy dappled shadows, wide 100-bay)
TEST_FRAMES = [
    ("sitabuldi", 0),   # 28 bays, cloudy
    ("sitabuldi", 5),   # 28 bays, sunny rush (4 empty / 24 occ)
    ("dharampeth", 0),  # 40 bays, sunny strong tree shadows!
    ("sadar", 0),       # 100 bays, wide CCTV sunny!
]


def evaluate_prediction(res):
    tp = tn = fp = fn = unk = 0
    for b in res["bays"]:
        gt = b["gt_occupied"]
        st = b["status"]
        if st == "unknown":
            unk += 1
            continue
        pred_occ = st == "occupied"
        if gt and pred_occ:
            tp += 1
        elif (not gt) and (not pred_occ):
            tn += 1
        elif (not gt) and pred_occ:
            fp += 1
        else:
            fn += 1
    total = tp + tn + fp + fn + unk
    correct = tp + tn
    acc = (correct / float(total) * 100.0) if total else 0.0
    return {
        "total": total,
        "correct": correct,
        "unknown": unk,
        "tp": tp,
        "tn": tn,
        "fp": fp,
        "fn": fn,
        "accuracy_pct": round(acc, 2),
    }


def main():
    catalog = json.load(open(os.path.join(ROOT, "data", "sample_frames.json")))
    results = []

    for model_id, mode in MODELS_TO_TEST:
        print(f"\n=== Testing {model_id} [{mode}] ===")
        per_frame = []
        tot_correct = tot_bays = tot_in = tot_out = tot_ms = 0
        tot_cost_usd = 0.0
        errors = 0

        for lane_id, fidx in TEST_FRAMES:
            fr = catalog[lane_id][fidx]
            img_path = os.path.join(ROOT, fr["image_path"])
            try:
                out = classify_calibrated_bays(img_path, fr["bays"], model_id=model_id, mode=mode)
                ev = evaluate_prediction(out)
                bm = out["bedrock"]
                tot_correct += ev["correct"]
                tot_bays += ev["total"]
                tot_in += bm["input_tokens"]
                tot_out += bm["output_tokens"]
                tot_ms += bm["latency_ms"]
                tot_cost_usd += bm["cost_usd"]
                print(
                    f"  {lane_id}[{fidx+1}] ({fr['weather']}, {ev['total']} bays): "
                    f"acc={ev['accuracy_pct']:.1f}% ({ev['correct']}/{ev['total']}) "
                    f"unk={ev['unknown']} in={bm['input_tokens']} out={bm['output_tokens']} "
                    f"lat={bm['latency_ms']}ms cost=${bm['cost_usd']:.5f}"
                )
                per_frame.append(
                    {
                        "lane_id": lane_id,
                        "frame_id": fr["frame_id"],
                        "weather": fr["weather"],
                        "eval": ev,
                        "bedrock": bm,
                        "pred_available": out["available_count"],
                        "gt_available": fr["gt_empty"],
                    }
                )
            except Exception as e:
                errors += 1
                print(f"  {lane_id}[{fidx+1}] ERROR: {e}")
                per_frame.append({"lane_id": lane_id, "frame_id": fr["frame_id"], "error": str(e)})
            time.sleep(0.4)

        n_ok = sum(1 for pf in per_frame if "eval" in pf)
        overall_acc = round(tot_correct / float(tot_bays) * 100.0, 2) if tot_bays else 0.0
        avg_cost_usd = round(tot_cost_usd / n_ok, 6) if n_ok else 0.0
        avg_lat_ms = int(round(tot_ms / float(n_ok))) if n_ok else 0
        monthly_1cam_usd = round(avg_cost_usd * 28800, 2)
        summary = {
            "model_id": model_id,
            "label": MODEL_PRICING.get(model_id, {}).get("label", model_id),
            "mode": mode,
            "residency": MODEL_PRICING.get(model_id, {}).get("residency", "ap-south-1 (Mumbai)"),
            "frames_tested": len(TEST_FRAMES),
            "frames_succeeded": n_ok,
            "errors": errors,
            "total_bays_evaluated": tot_bays,
            "correct_bays": tot_correct,
            "overall_accuracy_pct": overall_acc,
            "avg_latency_ms": avg_lat_ms,
            "avg_input_tokens": int(round(tot_in / float(n_ok))) if n_ok else 0,
            "avg_output_tokens": int(round(tot_out / float(n_ok))) if n_ok else 0,
            "avg_cost_per_scan_usd": avg_cost_usd,
            "avg_cost_per_scan_inr": round(avg_cost_usd * USD_TO_INR, 4),
            "est_monthly_1cam_16h_usd": monthly_1cam_usd,
            "est_monthly_1cam_16h_inr": round(monthly_1cam_usd * USD_TO_INR, 0),
            "per_frame": per_frame,
        }
        results.append(summary)

    # Sort best accuracy first
    results.sort(key=lambda x: (-x["overall_accuracy_pct"], x["avg_cost_per_scan_usd"]))

    out_path = os.path.join(ROOT, "data", "benchmark_results.json")
    with open(out_path, "w") as f:
        json.dump(
            {
                "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                "region": "ap-south-1",
                "usd_to_inr": USD_TO_INR,
                "dataset": "PKLot (ufpr04, ufpr05, pucpr) — 4 real CCTV frames, 196 bays total",
                "results": results,
            },
            f,
            indent=2,
        )
    print(f"\nSaved benchmark results to {out_path}")
    print("\n=== LEADERBOARD ===")
    for r in results:
        print(
            f"  {r['overall_accuracy_pct']:5.1f}% | {r['model_id']:40s} [{r['mode']:13s}] "
            f"| {r['avg_latency_ms']:5d}ms | ${r['avg_cost_per_scan_usd']:.5f}/scan | ₹{r['est_monthly_1cam_16h_inr']:,.0f}/cam/mo"
        )


if __name__ == "__main__":
    main()
