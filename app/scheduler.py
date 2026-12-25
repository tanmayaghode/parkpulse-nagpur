import json
import os
import queue
import threading
import time
import uuid
from typing import Any, Callable, Dict, List, Optional

from app.bedrock_vision import classify_calibrated_bays, detect_uncalibrated_image
from app.config import (
    BASE_DIR,
    DATA_DIR,
    ensure_dirs,
    get_bedrock_model_id,
    get_motion_threshold,
    get_scan_interval,
    MODEL_PRICING,
    RUNTIME_DIR,
    UPLOAD_DIR,
    USD_TO_INR,
)
from app.image_utils import compute_frame_diff_pct


class ParkingStateManager:
    """Manages per-lane 60-second capture-and-infer loop, history, SSE fan-out, and uploads."""

    def __init__(self) -> None:
        ensure_dirs()
        self.lock = threading.RLock()
        self.lanes_cfg = json.load(open(os.path.join(DATA_DIR, "lanes_config.json"), encoding="utf-8"))
        self.sample_frames = json.load(open(os.path.join(DATA_DIR, "sample_frames.json"), encoding="utf-8"))

        self.interval_seconds = get_scan_interval()
        self.model_id = get_bedrock_model_id()
        self.inference_mode = os.environ.get("INFERENCE_MODE", "auto").strip() or "auto"
        self.motion_threshold = get_motion_threshold()
        self.auto_enabled = True

        self.active_lane_id = self.lanes_cfg["lanes"][0]["id"]
        self.next_scan_at = time.time() + self.interval_seconds
        self.is_scanning = False
        self.last_error: Optional[str] = None
        self.total_scans_completed = 0
        self.total_cost_usd = 0.0
        self.total_skipped_motion = 0

        # Track per-lane cursor & latest snapshot
        self.lane_cursor: Dict[str, int] = {}
        self.lane_latest: Dict[str, Dict[str, Any]] = {}
        self.lane_history: Dict[str, List[Dict[str, Any]]] = {}
        self.lane_prev_img: Dict[str, str] = {}
        self.citizen_reports: List[Dict[str, Any]] = []
        self.custom_uploads: List[Dict[str, Any]] = []

        for lane in self.lanes_cfg["lanes"]:
            lid = lane["id"]
            self.lane_cursor[lid] = 0
            self.lane_history[lid] = []

        self._subscribers: List[queue.Queue] = []
        self._stop_event = threading.Event()
        self._wake_event = threading.Event()
        self._thread: Optional[threading.Thread] = None

        self._load_persisted_state()

    def _state_file(self) -> str:
        return os.path.join(RUNTIME_DIR, "state.json")

    def _load_persisted_state(self) -> None:
        sf = self._state_file()
        if not os.path.exists(sf):
            return
        try:
            saved = json.load(open(sf, encoding="utf-8"))
            self.lane_cursor.update(saved.get("lane_cursor", {}))
            self.lane_latest.update(saved.get("lane_latest", {}))
            self.lane_history.update(saved.get("lane_history", {}))
            self.total_scans_completed = int(saved.get("total_scans_completed", 0))
            self.total_cost_usd = float(saved.get("total_cost_usd", 0.0))
            self.total_skipped_motion = int(saved.get("total_skipped_motion", 0))
            self.citizen_reports = saved.get("citizen_reports", [])[-50:]
            self.custom_uploads = saved.get("custom_uploads", [])[-10:]
        except Exception:
            pass

    def _save_state(self) -> None:
        try:
            payload = {
                "lane_cursor": self.lane_cursor,
                "lane_latest": self.lane_latest,
                "lane_history": {k: v[-40:] for k, v in self.lane_history.items()},
                "total_scans_completed": self.total_scans_completed,
                "total_cost_usd": round(self.total_cost_usd, 6),
                "total_skipped_motion": self.total_skipped_motion,
                "citizen_reports": self.citizen_reports[-50:],
                "custom_uploads": self.custom_uploads[-10:],
            }
            tmp = self._state_file() + ".tmp"
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(payload, f)
            os.replace(tmp, self._state_file())
        except Exception:
            pass

    def subscribe(self) -> queue.Queue:
        q: queue.Queue = queue.Queue(maxsize=20)
        with self.lock:
            self._subscribers.append(q)
        return q

    def unsubscribe(self, q: queue.Queue) -> None:
        with self.lock:
            if q in self._subscribers:
                self._subscribers.remove(q)

    def _broadcast(self, event: str, data: Dict[str, Any]) -> None:
        msg = {"event": event, "data": data}
        with self.lock:
            dead = []
            for q in self._subscribers:
                try:
                    q.put_nowait(msg)
                except queue.Full:
                    dead.append(q)
            for q in dead:
                self._subscribers.remove(q)

    def start(self) -> None:
        if self._thread and self._thread.is_alive():
            return
        self._stop_event.clear()
        self._thread = threading.Thread(target=self._loop, name="parkpulse-scheduler", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop_event.set()
        self._wake_event.set()

    def _loop(self) -> None:
        # Warm-up initial live scan on all lanes that don't have cached state yet
        missing = [l["id"] for l in self.lanes_cfg["lanes"] if l["id"] not in self.lane_latest]
        for lid in missing:
            if self._stop_event.is_set():
                return
            try:
                self.scan_lane(lid, advance=False, reason="startup")
            except Exception as e:
                with self.lock:
                    self.last_error = f"{lid}: {e}"
                self._broadcast("error", {"lane_id": lid, "message": str(e)})

        with self.lock:
            self.next_scan_at = time.time() + self.interval_seconds
        self._broadcast("tick", self.get_status_meta())

        while not self._stop_event.is_set():
            now = time.time()
            with self.lock:
                enabled = self.auto_enabled
                due = self.next_scan_at
            if not enabled:
                self._wake_event.wait(timeout=1.0)
                self._wake_event.clear()
                continue
            wait_s = due - now
            if wait_s > 0:
                self._wake_event.wait(timeout=min(wait_s, 1.0))
                self._wake_event.clear()
                continue
            # Run 1-minute cycle across active lane (advancing to next CCTV frame)
            with self.lock:
                target_lane = self.active_lane_id
            try:
                self.scan_lane(target_lane, advance=True, reason="scheduled_60s")
            except Exception as e:
                with self.lock:
                    self.last_error = f"{target_lane}: {e}"
                self._broadcast("error", {"lane_id": target_lane, "message": str(e)})
            with self.lock:
                self.next_scan_at = time.time() + self.interval_seconds
            self._broadcast("tick", self.get_status_meta())

    def get_lane_cfg(self, lane_id: str) -> Dict[str, Any]:
        for l in self.lanes_cfg["lanes"]:
            if l["id"] == lane_id:
                return l
        raise KeyError(f"Unknown lane: {lane_id}")

    def _compute_ground_truth_eval(self, bays: List[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
        labeled = [b for b in bays if b.get("gt_occupied") is not None]
        if not labeled:
            return None
        correct = 0
        tp = tn = fp = fn = unk = 0
        for b in labeled:
            gt = bool(b["gt_occupied"])
            st = b["status"]
            if st == "unknown":
                unk += 1
                continue
            pred_occ = st == "occupied"
            if gt == pred_occ:
                correct += 1
            if gt and pred_occ:
                tp += 1
            elif (not gt) and (not pred_occ):
                tn += 1
            elif (not gt) and pred_occ:
                fp += 1
            else:
                fn += 1
        total = len(labeled)
        return {
            "total": total,
            "correct": correct,
            "accuracy_pct": round((correct / float(total)) * 100.0, 1) if total else 0.0,
            "tp": tp,
            "tn": tn,
            "fp": fp,
            "fn": fn,
            "unknown": unk,
        }

    def scan_lane(
        self,
        lane_id: str,
        advance: bool = False,
        frame_index: Optional[int] = None,
        reason: str = "manual",
        force_model: Optional[str] = None,
        force_mode: Optional[str] = None,
    ) -> Dict[str, Any]:
        frames = self.sample_frames.get(lane_id, [])
        if not frames:
            raise ValueError(f"No sample frames for lane {lane_id}")

        with self.lock:
            self.is_scanning = True
            self.last_error = None
            cur = self.lane_cursor.get(lane_id, 0)
            if frame_index is not None:
                idx = frame_index % len(frames)
            elif advance:
                idx = (cur + 1) % len(frames)
            else:
                idx = cur % len(frames)
            self.lane_cursor[lane_id] = idx
            model_to_use = force_model or self.model_id
            mode_to_use = force_mode or self.inference_mode
            motion_thr = self.motion_threshold
            prev_path = self.lane_prev_img.get(lane_id)
            prev_latest = self.lane_latest.get(lane_id)

        self._broadcast("scan_started", {"lane_id": lane_id, "frame_index": idx, "reason": reason})

        try:
            fr = frames[idx]
            img_abs = os.path.join(BASE_DIR, fr["image_path"])

            # Optional motion/change gating (skips redundant Bedrock calls when scene didn't change)
            diff_pct = 100.0
            if prev_path and os.path.exists(prev_path):
                diff_pct = compute_frame_diff_pct(prev_path, img_abs)

            if (
                reason == "scheduled_60s"
                and motion_thr > 0.0
                and prev_latest is not None
                and diff_pct < motion_thr
                and prev_latest.get("frame_id") == fr["frame_id"]
            ):
                snap = dict(prev_latest)
                snap["scanned_at"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
                snap["scanned_epoch"] = time.time()
                snap["scan_reason"] = "skipped_unchanged"
                snap["motion_diff_pct"] = diff_pct
                with self.lock:
                    self.total_skipped_motion += 1
                    self.lane_latest[lane_id] = snap
                    self.is_scanning = False
                    self._save_state()
                self._broadcast("scan_complete", {"lane_id": lane_id, "snapshot": snap})
                return snap

            res = classify_calibrated_bays(
                image_path=img_abs,
                bays=fr["bays"],
                model_id=model_to_use,
                mode=mode_to_use,
            )

            gt_eval = self._compute_ground_truth_eval(res["bays"])
            lane_cfg = self.get_lane_cfg(lane_id)
            compact_set = set(lane_cfg.get("compact_ids", []))
            for b in res["bays"]:
                b["compact_2w"] = int(b["id"]) in compact_set

            # Find best open cluster (longest consecutive available bays within a row group)
            status_map = {int(b["id"]): b["status"] for b in res["bays"]}
            best_cluster: List[int] = []
            for rg in lane_cfg.get("row_groups", []):
                run: List[int] = []
                for bid in rg["ids"]:
                    if status_map.get(bid) == "available":
                        run.append(bid)
                        if len(run) > len(best_cluster):
                            best_cluster = list(run)
                    else:
                        run = []

            now_epoch = time.time()
            # Automatic zero-touch temporal telemetry (no driver check-in or reporting!)
            prev_bays_map = {}
            if prev_latest and prev_latest.get("bays"):
                prev_bays_map = {int(pb["id"]): pb for pb in prev_latest["bays"]}
            long_stay_ids: List[int] = []
            changed_count = 0
            for b in res["bays"]:
                bid = int(b["id"])
                prev_b = prev_bays_map.get(bid)
                if b["status"] == "occupied":
                    prev_streak = int(prev_b.get("stay_streak", 0)) if prev_b and prev_b.get("status") == "occupied" else 0
                    b["stay_streak"] = prev_streak + 1
                else:
                    b["stay_streak"] = 0
                if prev_b is not None and prev_b.get("status") != b["status"]:
                    b["just_changed"] = True
                    changed_count += 1
                else:
                    b["just_changed"] = False
                b["check_status"] = "confirmed" if int(b.get("confidence", 0)) >= 85 else "auto_resolved"
                if b["stay_streak"] >= 4:
                    long_stay_ids.append(bid)

            auto_alerts = {
                "long_stay_count": len(long_stay_ids),
                "long_stay_ids": long_stay_ids[:8],
                "just_changed_count": changed_count,
                "low_visibility": fr["weather"] in ("rainy", "cloudy") and res["visibility"] in ("rainy", "shadowed", "low_light"),
                "double_checked_spots": sum(1 for b in res["bays"] if b.get("check_status") == "double_checked"),
                "agreement_pct": round(
                    sum(1 for b in res["bays"] if int(b.get("confidence", 0)) >= 85) / float(max(1, len(res["bays"]))) * 100.0, 1
                ),
            }

            snap = {
                "lane_id": lane_id,
                "frame_id": fr["frame_id"],
                "frame_index": idx,
                "frame_count": len(frames),
                "frame_label": fr["label"],
                "image_url": fr["image_url"],
                "weather": fr["weather"],
                "source_dataset": fr["source_dataset"],
                "source_captured_at": fr["captured_at"],
                "width": fr["width"],
                "height": fr["height"],
                "scanned_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(now_epoch)),
                "scanned_epoch": now_epoch,
                "scan_reason": reason,
                "motion_diff_pct": diff_pct,
                "available_count": res["available_count"],
                "occupied_count": res["occupied_count"],
                "total_count": res["total_count"],
                "unknown_count": res["unknown_count"],
                "occupancy_pct": res["occupancy_pct"],
                "avg_confidence": res["avg_confidence"],
                "scene_notes": res["scene_notes"],
                "visibility": res["visibility"],
                "recommended_cluster": best_cluster,
                "bays": res["bays"],
                "auto_alerts": auto_alerts,
                "gt_empty": fr["gt_empty"],
                "gt_occupied": fr["gt_occupied"],
                "gt_eval": gt_eval,
                "bedrock": res["bedrock"],
            }

            with self.lock:
                self.lane_latest[lane_id] = snap
                self.lane_prev_img[lane_id] = img_abs
                self.lane_history.setdefault(lane_id, []).append(
                    {
                        "t": snap["scanned_at"],
                        "epoch": now_epoch,
                        "frame_label": fr["label"],
                        "available": snap["available_count"],
                        "occupied": snap["occupied_count"],
                        "total": snap["total_count"],
                        "occupancy_pct": snap["occupancy_pct"],
                        "accuracy_pct": gt_eval["accuracy_pct"] if gt_eval else None,
                        "latency_ms": res["bedrock"]["latency_ms"],
                        "cost_usd": res["bedrock"]["cost_usd"],
                        "model_id": res["bedrock"]["model_id"],
                    }
                )
                self.lane_history[lane_id] = self.lane_history[lane_id][-40:]
                self.total_scans_completed += 1
                self.total_cost_usd += float(res["bedrock"]["cost_usd"])
                self.is_scanning = False
                if reason != "startup":
                    self.next_scan_at = time.time() + self.interval_seconds
                self._save_state()

            self._broadcast("scan_complete", {"lane_id": lane_id, "snapshot": snap})
            return snap
        except Exception as e:
            with self.lock:
                self.is_scanning = False
                self.last_error = f"{lane_id}: {e}"
            raise

    def analyze_upload(self, file_bytes: bytes, filename: str) -> Dict[str, Any]:
        """Run zero-shot Bedrock parking detection on any user-uploaded CCTV photo."""
        ext = os.path.splitext(filename or "upload.jpg")[1].lower()
        if ext not in (".jpg", ".jpeg", ".png", ".webp"):
            ext = ".jpg"
        uid = uuid.uuid4().hex[:10]
        save_name = f"upload_{uid}{ext}"
        save_path = os.path.join(UPLOAD_DIR, save_name)
        with open(save_path, "wb") as f:
            f.write(file_bytes)

        with self.lock:
            self.is_scanning = True
            model_to_use = self.model_id
        try:
            res = detect_uncalibrated_image(save_path, model_id=model_to_use)
            now_epoch = time.time()
            result = {
                "upload_id": uid,
                "filename": os.path.basename(filename or save_name),
                "image_url": f"/api/uploads/{save_name}",
                "scanned_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(now_epoch)),
                "scanned_epoch": now_epoch,
                "available_count": res["available_count"],
                "occupied_count": res["occupied_count"],
                "total_count": res["total_count"],
                "occupancy_pct": res["occupancy_pct"],
                "avg_confidence": res["avg_confidence"],
                "scene_notes": res["scene_notes"],
                "visibility": res["visibility"],
                "bays": res["bays"],
                "bedrock": res["bedrock"],
            }
            with self.lock:
                self.custom_uploads.append(result)
                self.custom_uploads = self.custom_uploads[-10:]
                self.total_scans_completed += 1
                self.total_cost_usd += float(res["bedrock"]["cost_usd"])
                self.is_scanning = False
                self._save_state()
            self._broadcast("upload_complete", result)
            return result
        except Exception as e:
            with self.lock:
                self.is_scanning = False
                self.last_error = f"upload: {e}"
            raise

    def add_citizen_report(self, lane_id: str, bay_id: Optional[int], issue: str, note: str = "") -> Dict[str, Any]:
        rep = {
            "id": uuid.uuid4().hex[:8],
            "lane_id": lane_id,
            "bay_id": bay_id,
            "issue": str(issue)[:60],
            "note": str(note)[:200],
            "created_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        }
        with self.lock:
            self.citizen_reports.append(rep)
            self._save_state()
        self._broadcast("report_added", rep)
        return rep

    def update_settings(
        self,
        auto_enabled: Optional[bool] = None,
        interval_seconds: Optional[int] = None,
        model_id: Optional[str] = None,
        inference_mode: Optional[str] = None,
        active_lane_id: Optional[str] = None,
        motion_threshold: Optional[float] = None,
    ) -> Dict[str, Any]:
        with self.lock:
            if auto_enabled is not None:
                self.auto_enabled = bool(auto_enabled)
                if self.auto_enabled:
                    self.next_scan_at = time.time() + self.interval_seconds
            if interval_seconds is not None:
                self.interval_seconds = max(15, min(300, int(interval_seconds)))
                self.next_scan_at = time.time() + self.interval_seconds
            if model_id is not None and model_id in MODEL_PRICING:
                self.model_id = model_id
            if inference_mode in ("auto", "contact_sheet", "som"):
                self.inference_mode = inference_mode
            if active_lane_id is not None and active_lane_id in self.sample_frames:
                self.active_lane_id = active_lane_id
            if motion_threshold is not None:
                self.motion_threshold = max(0.0, min(50.0, float(motion_threshold)))
            self._wake_event.set()
        meta = self.get_status_meta()
        self._broadcast("tick", meta)
        return meta

    def get_status_meta(self) -> Dict[str, Any]:
        with self.lock:
            return {
                "auto_enabled": self.auto_enabled,
                "interval_seconds": self.interval_seconds,
                "next_scan_at": self.next_scan_at,
                "seconds_remaining": max(0, int(round(self.next_scan_at - time.time()))),
                "is_scanning": self.is_scanning,
                "active_lane_id": self.active_lane_id,
                "model_id": self.model_id,
                "inference_mode": self.inference_mode,
                "motion_threshold": self.motion_threshold,
                "total_scans_completed": self.total_scans_completed,
                "total_skipped_motion": self.total_skipped_motion,
                "total_cost_usd": round(self.total_cost_usd, 6),
                "total_cost_inr": round(self.total_cost_usd * USD_TO_INR, 3),
                "last_error": self.last_error,
            }

    def get_full_state(self) -> Dict[str, Any]:
        bench_path = os.path.join(DATA_DIR, "benchmark_results.json")
        benchmark = None
        if os.path.exists(bench_path):
            try:
                benchmark = json.load(open(bench_path, encoding="utf-8"))
            except Exception:
                benchmark = None

        with self.lock:
            lanes_payload = []
            for lane in self.lanes_cfg["lanes"]:
                lid = lane["id"]
                frames_info = [
                    {
                        "index": fr["index"],
                        "frame_id": fr["frame_id"],
                        "label": fr["label"],
                        "weather": fr["weather"],
                        "gt_empty": fr["gt_empty"],
                        "gt_total": fr["gt_total"],
                    }
                    for fr in self.sample_frames.get(lid, [])
                ]
                lanes_payload.append(
                    {
                        **lane,
                        "frames": frames_info,
                        "latest": self.lane_latest.get(lid),
                        "history": self.lane_history.get(lid, []),
                    }
                )
            return {
                "city": self.lanes_cfg["city"],
                "project": self.lanes_cfg["project"],
                "brand": self.lanes_cfg["brand"],
                "usd_to_inr": USD_TO_INR,
                "models": MODEL_PRICING,
                "meta": self.get_status_meta(),
                "lanes": lanes_payload,
                "rollout_phases": self.lanes_cfg.get("rollout_phases", []),
                "benchmark": benchmark,
                "citizen_reports": self.citizen_reports[-20:],
                "custom_uploads": self.custom_uploads[-5:],
            }
