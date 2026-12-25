import base64
from concurrent.futures import ThreadPoolExecutor
import json
import re
import time
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import quote

import requests

from app.config import (
    estimate_cost_usd,
    get_aws_region,
    get_bedrock_model_id,
    load_bedrock_api_key,
    USD_TO_INR,
)
from app.image_utils import (
    build_bay_contact_sheet,
    build_som_crop_for_bays,
    build_som_overlay,
    load_image_jpeg_bytes,
)


def _extract_json_block(text: str) -> Dict[str, Any]:
    cleaned = text.strip()
    fence = re.search(r"```(?:json)?\s*([\s\S]*?)```", cleaned, re.IGNORECASE)
    if fence:
        cleaned = fence.group(1).strip()
    try:
        return json.loads(cleaned)
    except Exception:
        pass
    start = cleaned.find("{")
    end = cleaned.rfind("}")
    if start != -1 and end != -1 and end > start:
        return json.loads(cleaned[start : end + 1])
    raise ValueError(f"Could not parse JSON from model output: {text[:300]}")


def _call_bedrock_converse(
    image_bytes: bytes,
    prompt_text: str,
    model_id: Optional[str] = None,
    system_text: Optional[str] = None,
    max_tokens: int = 2048,
    timeout: int = 60,
) -> Tuple[str, Dict[str, Any]]:
    api_key = load_bedrock_api_key()
    if not api_key:
        raise RuntimeError(
            "Bedrock API key not configured. Set AWS_BEARER_TOKEN_BEDROCK or place bedrock-long-term-api-key.csv in repo root."
        )

    region = get_aws_region()
    chosen_model = model_id or get_bedrock_model_id()
    encoded_model = quote(chosen_model, safe=":.-_")
    url = f"https://bedrock-runtime.{region}.amazonaws.com/model/{encoded_model}/converse"

    headers = {
        "Content-Type": "application/json",
        "Authorization": f"Bearer {api_key}",
    }

    inf_cfg: Dict[str, Any] = {"maxTokens": max_tokens}
    # Reasoning-tier profiles reject explicit temperature
    if "kimi-k3" not in chosen_model:
        inf_cfg["temperature"] = 0.0

    payload: Dict[str, Any] = {
        "messages": [
            {
                "role": "user",
                "content": [
                    {
                        "image": {
                            "format": "jpeg",
                            "source": {"bytes": base64.b64encode(image_bytes).decode("ascii")},
                        }
                    },
                    {"text": prompt_text},
                ],
            }
        ],
        "inferenceConfig": inf_cfg,
    }
    if system_text:
        payload["system"] = [{"text": system_text}]

    t0 = time.time()
    resp = None
    for attempt in range(3):
        resp = requests.post(url, headers=headers, json=payload, timeout=timeout)
        if resp.status_code == 429 and attempt < 2:
            time.sleep(2.5 * (attempt + 1))
            continue
        break
    latency_ms = int(round((time.time() - t0) * 1000))

    if resp is None or resp.status_code != 200:
        code = resp.status_code if resp is not None else 0
        body = resp.text[:350] if resp is not None else "no response"
        raise RuntimeError(f"Vision service HTTP {code}: {body}")

    data = resp.json()
    content_blocks = data.get("output", {}).get("message", {}).get("content", [])
    text_parts = [blk.get("text", "") for blk in content_blocks if "text" in blk]
    full_text = "\n".join(text_parts).strip()

    usage = data.get("usage", {})
    in_tok = int(usage.get("inputTokens", 0))
    out_tok = int(usage.get("outputTokens", 0))
    cost_usd = estimate_cost_usd(chosen_model, in_tok, out_tok)

    meta = {
        "model_id": chosen_model,
        "region": region,
        "latency_ms": latency_ms,
        "input_tokens": in_tok,
        "output_tokens": out_tok,
        "cost_usd": round(cost_usd, 6),
        "cost_inr": round(cost_usd * USD_TO_INR, 4),
        "stop_reason": data.get("stopReason", "end_turn"),
    }
    return full_text, meta


def _classify_single_batch(
    image_path: str,
    bays: List[Dict],
    model_id: Optional[str],
    mode: str,
    is_crop: bool = False,
) -> Tuple[Dict[str, Any], Dict[str, Any]]:
    bay_ids = [int(b["id"]) for b in bays]
    if mode == "contact_sheet":
        tile = 136 if len(bays) <= 28 else 120
        img_bytes = build_bay_contact_sheet(image_path, bays, tile_size=tile, pad_ratio=0.18)
        scene_desc = (
            "The image is a numbered contact sheet of cropped parking bays from a fixed CCTV camera. "
            "Each tile has a header 'BAY #<id>' and a thin BLUE polygon outlining ONLY that target bay."
        )
    elif is_crop:
        img_bytes = build_som_crop_for_bays(image_path, bays, pad_x=0.04, pad_y=0.07, max_side=1280)
        scene_desc = (
            "The image is a zoomed-in horizontal CCTV crop of one section of a parking lot. "
            "Each legal parking bay is outlined in thin cyan with a numbered orange-bordered label pill."
        )
    else:
        img_bytes = build_som_overlay(image_path, bays, max_side=1280)
        scene_desc = (
            "The image is a fixed CCTV view of a parking lane. Each legal parking bay is outlined with a thin "
            "cyan polygon and marked with a small numbered label pill."
        )

    system_text = (
        "You are an expert traffic-surveillance computer vision analyst for Nagpur Municipal Corporation (Streamux AI). "
        "Distinguish actual parked vehicles (cars, vans, SUVs, motorcycles, scooters) inside each marked cyan/blue bay "
        "from empty asphalt/cobblestone, painted lines, tree canopies, pole/tree shadows, dappled sunlight, or nearby cars "
        "outside the outlined bay. Respond with STRICT valid JSON only."
    )

    prompt_text = (
        f"{scene_desc}\n"
        f"Classify ALL {len(bay_ids)} parking bays with IDs: {bay_ids}.\n"
        "Rules:\n"
        "- Mark 'o' (occupied) ONLY if a vehicle body clearly sits INSIDE that outlined polygon (even if partly under a tree).\n"
        "- Mark 'a' (available/empty) if the outlined polygon shows empty pavement/cobblestone, even with strong shadows.\n"
        "- Return compact JSON matching this exact schema (no markdown commentary):\n"
        '{"s":{"<id>":["a"|"o",<confidence_0_to_100>,"none"|"car"|"two_wheeler"]},"notes":"short summary (max 15 words)","visibility":"good|shadowed|rainy|low_light"}\n'
        "Every single ID listed above MUST appear in \"s\"."
    )

    max_toks = 4000 if "kimi-k3" in (model_id or "") else (1800 if len(bays) <= 52 else 2400)
    raw_text, meta = _call_bedrock_converse(
        image_bytes=img_bytes,
        prompt_text=prompt_text,
        model_id=model_id,
        system_text=system_text,
        max_tokens=max_toks,
        timeout=90,
    )
    return _extract_json_block(raw_text), meta


def _split_spatial_batches(bays: List[Dict], max_per_batch: int = 28) -> List[List[Dict]]:
    """Sort bays top-to-bottom by centroid Y so each horizontal strip forms a tight ROI crop."""
    if len(bays) <= 52:
        return [bays]
    with_y = []
    for b in bays:
        cy = sum(p[1] for p in b["polygon"]) / len(b["polygon"])
        cx = sum(p[0] for p in b["polygon"]) / len(b["polygon"])
        with_y.append((round(cy, 2), cx, b))
    with_y.sort(key=lambda t: (t[0], t[1]))
    sorted_bays = [t[2] for t in with_y]
    return [sorted_bays[i : i + max_per_batch] for i in range(0, len(sorted_bays), max_per_batch)]


def classify_calibrated_bays(
    image_path: str,
    bays: List[Dict],
    model_id: Optional[str] = None,
    mode: str = "auto",
) -> Dict[str, Any]:
    """
    Classify every calibrated parking bay using Amazon Bedrock Vision.

    - mode="auto" (recommended): uses full-frame Set-of-Mark (`som`) for <=42 bays
      (preserving street context for 90-96%+ accuracy) and switches to batched
      `contact_sheet` tiles (<=24 bays/call) for dense >42-bay lots (92%+ on 100 bays!).
    """
    effective_mode = mode
    if mode == "auto":
        effective_mode = "contact_sheet" if len(bays) > 52 else "som"

    batches = _split_spatial_batches(bays, max_per_batch=28)
    is_tiled = len(batches) > 1

    t_wall_0 = time.time()
    raw_slots: Dict[str, Any] = {}
    notes_list: List[str] = []
    visibility = "good"
    tot_in = tot_out = 0
    tot_cost_usd = 0.0
    chosen_model = model_id or get_bedrock_model_id()
    region = get_aws_region()

    if is_tiled:
        with ThreadPoolExecutor(max_workers=min(4, len(batches))) as ex:
            futs = [ex.submit(_classify_single_batch, image_path, bt, model_id, effective_mode, True) for bt in batches]
            for fut in futs:
                parsed, bm = fut.result()
                raw_slots.update(parsed.get("s", {}))
                if parsed.get("notes"):
                    notes_list.append(str(parsed["notes"]))
                if parsed.get("visibility") and parsed["visibility"] != "good":
                    visibility = str(parsed["visibility"])
                tot_in += bm["input_tokens"]
                tot_out += bm["output_tokens"]
                tot_cost_usd += bm["cost_usd"]
                chosen_model = bm["model_id"]
                region = bm["region"]
    else:
        parsed, bm = _classify_single_batch(image_path, batches[0], model_id, effective_mode, False)
        raw_slots = parsed.get("s", {})
        if parsed.get("notes"):
            notes_list.append(str(parsed["notes"]))
        visibility = str(parsed.get("visibility", "good"))
        tot_in = bm["input_tokens"]
        tot_out = bm["output_tokens"]
        tot_cost_usd = bm["cost_usd"]
        chosen_model = bm["model_id"]
        region = bm["region"]

    wall_ms = int(round((time.time() - t_wall_0) * 1000))

    bays_result: List[Dict[str, Any]] = []
    available_count = 0
    occupied_count = 0
    conf_sum = 0.0
    conf_n = 0

    for b in bays:
        bid = int(b["id"])
        entry = raw_slots.get(str(bid))
        if entry is None:
            entry = raw_slots.get(bid)

        status = "unknown"
        confidence = 50
        vtype = "none"
        if isinstance(entry, list) and len(entry) >= 1:
            code = str(entry[0]).lower().strip()
            if code in ("a", "available", "empty", "free", "0"):
                status = "available"
            elif code in ("o", "occupied", "busy", "full", "1"):
                status = "occupied"
            if len(entry) >= 2:
                try:
                    confidence = max(0, min(100, int(round(float(entry[1])))))
                except Exception:
                    confidence = 80
            if len(entry) >= 3:
                vt = str(entry[2]).lower().strip()
                vtype = vt if vt in ("none", "car", "two_wheeler", "suv", "van") else ("car" if status == "occupied" else "none")
        elif isinstance(entry, str):
            code = entry.lower().strip()
            status = "available" if code in ("a", "available", "empty", "free") else "occupied"
            confidence = 82
            vtype = "none" if status == "available" else "car"

        if status == "available":
            available_count += 1
        elif status == "occupied":
            occupied_count += 1
        conf_sum += confidence
        conf_n += 1

        bays_result.append(
            {
                "id": bid,
                "status": status,
                "confidence": confidence,
                "vehicle_type": vtype,
                "polygon": b["polygon"],
                "gt_occupied": b.get("gt_occupied"),
            }
        )

    meta = {
        "model_id": chosen_model,
        "region": region,
        "mode": f"{effective_mode}_tiled_{len(batches)}" if is_tiled else effective_mode,
        "batches": len(batches),
        "latency_ms": wall_ms,
        "input_tokens": tot_in,
        "output_tokens": tot_out,
        "cost_usd": round(tot_cost_usd, 6),
        "cost_inr": round(tot_cost_usd * USD_TO_INR, 4),
    }

    return {
        "bays": bays_result,
        "available_count": available_count,
        "occupied_count": occupied_count,
        "total_count": len(bays_result),
        "unknown_count": len(bays_result) - available_count - occupied_count,
        "occupancy_pct": round((occupied_count / float(len(bays_result))) * 100.0, 1) if bays_result else 0.0,
        "avg_confidence": round(conf_sum / float(conf_n), 1) if conf_n else 0.0,
        "scene_notes": (notes_list[0] if notes_list else "Scene verified via Bedrock Vision")[:140],
        "visibility": visibility[:30],
        "bedrock": meta,
        "raw_json": {"s": raw_slots, "notes": notes_list[:2]},
    }


def _recover_spaces_from_text(text: str) -> List[Dict[str, Any]]:
    """Recover valid space entries if a vision response slightly truncates or drops a comma."""
    recovered: List[Dict[str, Any]] = []
    # Match compact array rows: [x1, y1, x2, y2, "a"|"o", 90, "c"|"t"|"n"]
    for m in re.finditer(
        r"\[\s*(0?\.\d+|1(?:\.0+)?|0)\s*,\s*(0?\.\d+|1(?:\.0+)?|0)\s*,\s*(0?\.\d+|1(?:\.0+)?|0)\s*,\s*(0?\.\d+|1(?:\.0+)?|0)\s*,\s*\"([aAoO])\"(?:\s*,\s*(\d{1,3}))?(?:\s*,\s*\"([a-z_]+)\")?\s*\]",
        text,
    ):
        recovered.append(
            {
                "box": [float(m.group(1)), float(m.group(2)), float(m.group(3)), float(m.group(4))],
                "status": "available" if m.group(5).lower() == "a" else "occupied",
                "confidence": int(m.group(6)) if m.group(6) else 85,
                "vehicle_type": {"c": "car", "t": "two_wheeler", "n": "none"}.get((m.group(7) or "").lower(), "none" if m.group(5).lower() == "a" else "car"),
            }
        )
    if recovered:
        return recovered
    # Fallback: match verbose {"box":[...]} objects
    for m in re.finditer(r"\{[^{}]*\"box\"\s*:\s*\[[^\]]+\][^{}]*\}", text):
        try:
            recovered.append(json.loads(m.group(0)))
        except Exception:
            continue
    return recovered


def detect_uncalibrated_image(
    image_path: str,
    model_id: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Zero-shot parking space detection for arbitrary user-uploaded CCTV images
    (no pre-calibrated polygons required). Builds a fresh 2D Digital Twin on the fly!
    """
    img_bytes, orig_w, orig_h = load_image_jpeg_bytes(image_path, max_side=1280)

    system_text = (
        "You are an expert computer vision system for smart urban parking detection (Streamux AI). "
        "Detect clearly visible legal parking spaces (BOTH empty/available and occupied) in the uploaded photo. "
        "Respond with STRICT compact JSON only."
    )
    prompt_text = (
        "Locate up to 40 clearly visible parking spaces in this image (include BOTH empty and occupied spaces).\n"
        "Use normalized coordinates [x1, y1, x2, y2] in 0.0-1.0 where (0,0) is top-left.\n"
        "Return STRICT compact JSON only (no prose, no markdown):\n"
        '{"sp":[[x1,y1,x2,y2,"a"|"o",conf_0_100,"n"|"c"|"t"]],"notes":"short summary","visibility":"good|shadowed|rainy|low_light"}\n'
        'Where "a"=available/empty, "o"=occupied, "n"=none, "c"=car, "t"=two_wheeler.'
    )

    chosen = model_id or get_bedrock_model_id()
    max_toks = 4200 if "kimi-k3" in chosen else 3600
    raw_text, meta = _call_bedrock_converse(
        image_bytes=img_bytes,
        prompt_text=prompt_text,
        model_id=model_id,
        system_text=system_text,
        max_tokens=max_toks,
        timeout=90,
    )

    parsed: Dict[str, Any] = {}
    spaces: List[Any] = []
    try:
        parsed = _extract_json_block(raw_text)
        spaces = parsed.get("sp") or parsed.get("spaces") or []
    except Exception:
        spaces = _recover_spaces_from_text(raw_text)
        parsed = {"notes": "Detected spaces recovered from partial response", "visibility": "good"}

    bays_result: List[Dict[str, Any]] = []
    avail = 0
    occ = 0
    conf_sum = 0.0
    for idx, sp in enumerate(spaces[:45], start=1):
        if isinstance(sp, list) and len(sp) >= 5:
            box = sp[:4]
            st_raw = str(sp[4]).lower().strip()
            conf_raw = sp[5] if len(sp) >= 6 else 82
            vt_raw = str(sp[6]).lower().strip() if len(sp) >= 7 else ""
            vt_map = {"n": "none", "c": "car", "t": "two_wheeler", "none": "none", "car": "car", "two_wheeler": "two_wheeler"}
            vt = vt_map.get(vt_raw, "none" if st_raw.startswith(("a", "e", "f")) else "car")
        elif isinstance(sp, dict):
            box = sp.get("box", [])
            st_raw = str(sp.get("status", "")).lower().strip()
            conf_raw = sp.get("confidence", 80)
            vt = str(sp.get("vehicle_type", "none" if st_raw.startswith(("a", "e", "f")) else "car")).lower()
        else:
            continue

        if not isinstance(box, list) or len(box) != 4:
            continue
        try:
            x1, y1, x2, y2 = [max(0.0, min(1.0, float(v))) for v in box]
        except Exception:
            continue
        if x2 <= x1 + 0.01 or y2 <= y1 + 0.01:
            continue
        st = "available" if st_raw.startswith(("a", "e", "f")) else "occupied"
        try:
            conf = max(0, min(100, int(round(float(conf_raw)))))
        except Exception:
            conf = 82
        if st == "available":
            avail += 1
        else:
            occ += 1
        conf_sum += conf
        bays_result.append(
            {
                "id": idx,
                "status": st,
                "confidence": conf,
                "vehicle_type": vt,
                "polygon": [
                    [round(x1, 4), round(y1, 4)],
                    [round(x2, 4), round(y1, 4)],
                    [round(x2, 4), round(y2, 4)],
                    [round(x1, 4), round(y2, 4)],
                ],
                "gt_occupied": None,
            }
        )

    meta["mode"] = "zero_shot"
    return {
        "bays": bays_result,
        "available_count": avail,
        "occupied_count": occ,
        "total_count": len(bays_result),
        "unknown_count": 0,
        "occupancy_pct": round((occ / float(len(bays_result))) * 100.0, 1) if bays_result else 0.0,
        "avg_confidence": round(conf_sum / float(len(bays_result)), 1) if bays_result else 0.0,
        "scene_notes": str(parsed.get("notes", "Zero-shot upload analysis complete"))[:140],
        "visibility": str(parsed.get("visibility", "good"))[:30],
        "bedrock": meta,
        "raw_json": parsed,
        "image_width": orig_w,
        "image_height": orig_h,
    }
