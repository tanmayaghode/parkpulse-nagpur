import copy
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
        # Preserve original default ROIs so operators can reset cleanly anytime
        self._orig_lanes_cfg = copy.deepcopy(self.lanes_cfg)
        self._orig_sample_frames = copy.deepcopy(self.sample_frames)

        self.interval_seconds = get_scan_interval()
        self.model_id = get_bedrock_model_id()
        self.inference_mode = os.environ.get("INFERENCE_MODE", "auto").strip() or "auto"
        self.motion_threshold = get_motion_threshold()
        self.overstay_threshold = max(2, min(10, int(os.environ.get("OVERSTAY_THRESHOLD", "4"))))
        self.np_alert_threshold = max(1, min(5, int(os.environ.get("NP_ALERT_THRESHOLD", "2"))))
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
            self.overstay_threshold = max(2, min(10, int(saved.get("overstay_threshold", self.overstay_threshold))))
            self.np_alert_threshold = max(1, min(5, int(saved.get("np_alert_threshold", self.np_alert_threshold))))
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
                "overstay_threshold": self.overstay_threshold,
                "np_alert_threshold": self.np_alert_threshold,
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

    @staticmethod
    def _build_consistent_summary(available: int, total: int, best_cluster: List[int]) -> str:
        if total <= 0:
            return "No parking spots configured yet — click '+ Add Spot' to draw one."
        if available <= 0:
            return f"All {total} mapped spots are currently occupied."
        pct = round((available / float(total)) * 100.0, 1)
        if len(best_cluster) >= 2:
            preview = ", ".join(str(x) for x in best_cluster[:5])
            suffix = "+" if len(best_cluster) > 5 else ""
            return f"{available} of {total} spots open ({pct}% free) — best cluster: Spots {preview}{suffix} ({len(best_cluster)} together)."
        return f"{available} of {total} spots open ({pct}% free) across mapped bays."

    @staticmethod
    def _reconcile_visibility(weather: str, raw_vis: str) -> str:
        w = (weather or "").lower().strip()
        rv = (raw_vis or "").lower().strip()
        if w == "rainy":
            return "rainy"
        if w == "cloudy":
            return "cloudy" if rv not in ("low_light", "rainy") else rv
        if w == "sunny":
            return "clear"
        return rv or "clear"

    @staticmethod
    def _explain_bay(b: Dict[str, Any], overstay_threshold: int = 4) -> str:
        bid = b.get("id")
        st = b.get("status", "unknown")
        conf = int(b.get("confidence", 0))
        chk = b.get("check_status", "confirmed")
        streak = int(b.get("stay_streak", 0))
        custom = bool(b.get("custom_roi", False))
        prefix = f"Spot #{bid}"
        if custom and st == "unknown":
            return f"{prefix} was just added — ready for the next automatic check."
        if st == "available":
            if chk == "double_checked":
                return f"{prefix} shows empty pavement. First two checks differed (shade/angle), so a zoomed tie-breaker confirmed it FREE ({conf}%)."
            return f"{prefix} shows clear empty pavement with no vehicle body inside ({conf}% confidence)."
        if st == "occupied":
            stay_note = f" Parked across {streak} checks straight (Long-Stay Watch)." if streak >= overstay_threshold else ""
            if chk == "double_checked":
                return f"{prefix} contains a parked vehicle. A zoomed tie-breaker resolved an earlier shadow/edge disagreement ({conf}%).{stay_note}"
            return f"{prefix} contains a parked vehicle body inside the spot outline ({conf}% confidence).{stay_note}"
        return f"{prefix} is currently being rechecked automatically."

    @staticmethod
    def _explain_no_parking_zone(z: Dict[str, Any], np_alert_threshold: int = 2) -> str:
        zid = z.get("id", "NP-1")
        name = z.get("name", "No-Parking Zone")
        st = z.get("status", "unknown")
        conf = int(z.get("confidence", 0))
        streak = int(z.get("stay_streak", 0))
        if st == "violation":
            if streak >= np_alert_threshold:
                mins = f"{streak} checks (~{streak} min)" if streak > 1 else "1st check"
                return f"{name} ({zid}) has a vehicle staying across {mins} — not a parking spot and blocking the lane ({conf}% confidence)."
            return f"{name} ({zid}) detected a stopped vehicle on check #{max(1, streak)} — watching automatically in case it stays beyond 1 minute ({conf}% confidence)."
        if st == "clear":
            return f"{name} ({zid}) is completely clear — no idle or parked vehicle blocking the lane ({conf}% confidence)."
        return f"{name} ({zid}) was just added — ready for the next automatic check."

    @staticmethod
    def _build_notifications(
        lane_cfg: Dict[str, Any],
        snap: Dict[str, Any],
        overstay_threshold: int = 4,
        np_alert_threshold: int = 2,
    ) -> List[Dict[str, Any]]:
        alerts: List[Dict[str, Any]] = []
        lid = lane_cfg["id"]
        lname = lane_cfg["name"]
        ts = snap.get("scanned_at")
        fidx = int(snap.get("frame_index", 0))
        flabel = snap.get("frame_label", "")

        for z in snap.get("no_parking_zones", []):
            if z.get("status") == "violation":
                streak = max(1, int(z.get("stay_streak", 1)))
                confirmed = streak >= np_alert_threshold
                if confirmed:
                    sev = "critical"
                    title = "Loitering in No-Parking!" if streak >= 2 else "Vehicle in No-Parking Zone"
                    msg = (
                        f"{z.get('name', z['id'])} ({z['id']}) occupied across {streak} checks (~{streak} min) — idle vehicle blocking lane."
                        if streak >= 2
                        else f"{z.get('name', z['id'])} ({z['id']}) has a vehicle stopped where parking is prohibited."
                    )
                else:
                    sev = "watch"
                    title = f"Watching Idle Vehicle ({z['id']})"
                    msg = (
                        f"{z.get('name', z['id'])} ({z['id']}) detected on check #{streak}. "
                        f"Will escalate if vehicle stays {np_alert_threshold}+ checks (> {np_alert_threshold - 1} min)."
                    )
                alerts.append({
                    "id": f"{lid}:{z['id']}:np",
                    "type": "no_parking",
                    "severity": sev,
                    "confirmed": confirmed,
                    "lane_id": lid,
                    "lane_name": lname,
                    "target_id": z["id"],
                    "target_type": "no_parking",
                    "frame_index": fidx,
                    "frame_label": flabel,
                    "title": title,
                    "message": msg,
                    "stay_streak": streak,
                    "timestamp": ts,
                })

        overstaying = sorted(
            [b for b in snap.get("bays", []) if b.get("status") == "occupied" and int(b.get("stay_streak", 0)) >= overstay_threshold],
            key=lambda b: (-int(b.get("stay_streak", 0)), int(b.get("id", 0))),
        )
        if len(overstaying) <= 3:
            for b in overstaying:
                streak = int(b.get("stay_streak", overstay_threshold))
                alerts.append({
                    "id": f"{lid}:{b['id']}:overstay",
                    "type": "overstay",
                    "severity": "warning",
                    "lane_id": lid,
                    "lane_name": lname,
                    "target_id": int(b["id"]),
                    "target_type": "parking",
                    "frame_index": fidx,
                    "frame_label": flabel,
                    "title": f"Long Stay at Spot #{b['id']}",
                    "message": f"Vehicle parked here for {streak} checks straight (over {overstay_threshold}-check limit).",
                    "stay_streak": streak,
                    "timestamp": ts,
                })
        else:
            top = overstaying[0]
            top_ids = ", #".join(str(b["id"]) for b in overstaying[:5])
            alerts.append({
                "id": f"{lid}:group:overstay",
                "type": "overstay",
                "severity": "warning",
                "lane_id": lid,
                "lane_name": lname,
                "target_id": int(top["id"]),
                "target_type": "parking",
                "frame_index": fidx,
                "frame_label": flabel,
                "title": f"{len(overstaying)} Long-Stay Spots Flagged",
                "message": f"Spots #{top_ids}... occupied {overstay_threshold}+ checks straight — auto-flagged for turnover review.",
                "stay_streak": int(top.get("stay_streak", overstay_threshold)),
                "timestamp": ts,
            })
        return alerts

    def _save_roi_configs(self) -> None:
        sf_path = os.path.join(DATA_DIR, "sample_frames.json")
        lc_path = os.path.join(DATA_DIR, "lanes_config.json")
        for path, data in ((sf_path, self.sample_frames), (lc_path, self.lanes_cfg)):
            tmp = path + ".tmp"
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(data, f, indent=2)
            os.replace(tmp, path)

    @staticmethod
    def _validate_polygon(polygon: Any) -> List[List[float]]:
        if not isinstance(polygon, list) or len(polygon) < 3 or len(polygon) > 8:
            raise ValueError("A parking spot needs 3 to 8 corner points.")
        pts: List[List[float]] = []
        for pt in polygon:
            if not isinstance(pt, (list, tuple)) or len(pt) != 2:
                raise ValueError("Invalid corner point format.")
            x = round(max(0.0, min(1.0, float(pt[0]))), 4)
            y = round(max(0.0, min(1.0, float(pt[1]))), 4)
            pts.append([x, y])
        xs = [p[0] for p in pts]
        ys = [p[1] for p in pts]
        if (max(xs) - min(xs)) < 0.01 or (max(ys) - min(ys)) < 0.01:
            raise ValueError("Drawn spot is too small. Please outline the full parking bay.")
        return pts

    def _recompute_snapshot_metrics(self, lane_cfg: Dict[str, Any], snap: Dict[str, Any]) -> Dict[str, Any]:
        bays = snap.get("bays", [])
        avail = sum(1 for b in bays if b.get("status") == "available")
        occ = sum(1 for b in bays if b.get("status") == "occupied")
        tot = len(bays)
        unk = tot - avail - occ
        status_map = {int(b["id"]): b["status"] for b in bays}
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
        for b in bays:
            b["reason"] = self._explain_bay(b, self.overstay_threshold)

        np_zones = snap.get("no_parking_zones")
        if np_zones is None:
            np_zones = []
            snap["no_parking_zones"] = np_zones
        for z in np_zones:
            z["reason"] = self._explain_no_parking_zone(z, self.np_alert_threshold)
        np_violations = [z for z in np_zones if z.get("status") == "violation"]
        np_confirmed = [z for z in np_violations if max(1, int(z.get("stay_streak", 1))) >= self.np_alert_threshold]

        snap["available_count"] = avail
        snap["occupied_count"] = occ
        snap["total_count"] = tot
        snap["unknown_count"] = unk
        snap["occupancy_pct"] = round((occ / float(tot)) * 100.0, 1) if tot else 0.0
        snap["avg_confidence"] = round(sum(float(b.get("confidence", 0)) for b in bays) / float(tot), 1) if tot else 0.0
        snap["recommended_cluster"] = best_cluster
        snap["visibility"] = self._reconcile_visibility(snap.get("weather", ""), snap.get("visibility", ""))
        snap["scene_notes"] = self._build_consistent_summary(avail, tot, best_cluster)
        snap["gt_eval"] = self._compute_ground_truth_eval(bays)
        long_stay_ids = [int(b["id"]) for b in bays if b.get("status") == "occupied" and int(b.get("stay_streak", 0)) >= self.overstay_threshold]
        double_chk = sum(1 for b in bays if b.get("check_status") == "double_checked")
        confirmed = sum(1 for b in bays if b.get("check_status") == "confirmed" or int(b.get("confidence", 0)) >= 85)
        snap["auto_alerts"] = {
            "long_stay_count": len(long_stay_ids),
            "long_stay_ids": long_stay_ids[:8],
            "overstay_threshold": self.overstay_threshold,
            "np_alert_threshold": self.np_alert_threshold,
            "no_parking_violations": len(np_violations),
            "no_parking_confirmed": len(np_confirmed),
            "no_parking_total": len(np_zones),
            "just_changed_count": sum(1 for b in bays if b.get("just_changed")),
            "low_visibility": snap["visibility"] in ("rainy", "low_light"),
            "double_checked_spots": double_chk,
            "agreement_pct": round(confirmed / float(max(1, tot)) * 100.0, 1),
        }
        snap["notifications"] = self._build_notifications(lane_cfg, snap, self.overstay_threshold, self.np_alert_threshold)
        return snap

    def add_roi(
        self,
        lane_id: str,
        polygon: Any,
        compact_2w: bool = False,
        row_label: str = "Custom Added Spots",
        zone_type: str = "parking",
        zone_name: str = "",
    ) -> Dict[str, Any]:
        pts = self._validate_polygon(polygon)
        if zone_type == "no_parking":
            with self.lock:
                lane_cfg = self.get_lane_cfg(lane_id)
                frames = self.sample_frames.get(lane_id, [])
                if not frames:
                    raise ValueError(f"Unknown lane: {lane_id}")
                np_list = lane_cfg.setdefault("no_parking_zones", [])
                nums = []
                for z in np_list:
                    parts = str(z.get("id", "")).split("-")
                    if len(parts) == 2 and parts[1].isdigit():
                        nums.append(int(parts[1]))
                nxt_num = (max(nums) + 1) if nums else 1
                zid = f"NP-{nxt_num}"
                zname = (zone_name or "").strip()[:48] or f"No-Parking Zone #{nxt_num}"
                zdef = {"id": zid, "name": zname, "zone_type": "no_parking", "polygon": pts, "custom_roi": True}
                np_list.append(copy.deepcopy(zdef))
                self._save_roi_configs()
                cur_idx = self.lane_cursor.get(lane_id, 0) % len(frames)
                cur_fr = frames[cur_idx]
                model_to_use = self.model_id

            zentry = {
                "id": zid,
                "name": zname,
                "zone_type": "no_parking",
                "polygon": pts,
                "status": "unknown",
                "confidence": 0,
                "vehicle_type": "none",
                "stay_streak": 0,
                "custom_roi": True,
                "check_status": "pending",
            }
            try:
                img_abs = os.path.join(BASE_DIR, cur_fr["image_path"])
                check = classify_calibrated_bays(
                    img_abs,
                    [{"id": 900 + nxt_num, "polygon": pts}],
                    model_id=model_to_use,
                    mode="contact_sheet",
                )
                if check["bays"]:
                    cb = check["bays"][0]
                    zentry["status"] = "violation" if cb["status"] == "occupied" else "clear"
                    zentry["confidence"] = cb["confidence"]
                    zentry["vehicle_type"] = cb["vehicle_type"]
                    zentry["stay_streak"] = 1 if zentry["status"] == "violation" else 0
                    zentry["check_status"] = "confirmed"
                    with self.lock:
                        self.total_cost_usd += float(check["bedrock"]["cost_usd"])
            except Exception as e:
                print(f"[NP ROI ADD] Instant check deferred for {zid}: {e}")
            zentry["reason"] = self._explain_no_parking_zone(zentry, self.np_alert_threshold)

            with self.lock:
                snap = self.lane_latest.get(lane_id)
                if snap:
                    snap.setdefault("no_parking_zones", []).append(zentry)
                    self._recompute_snapshot_metrics(lane_cfg, snap)
                self._save_state()
            if snap:
                self._broadcast("scan_complete", {"lane_id": lane_id, "snapshot": snap})
            return {"ok": True, "zone": zentry, "bay": zentry, "snapshot": snap}
        with self.lock:
            lane_cfg = self.get_lane_cfg(lane_id)
            frames = self.sample_frames.get(lane_id, [])
            if not frames:
                raise ValueError(f"Unknown lane: {lane_id}")
            existing_ids = {int(b["id"]) for fr in frames for b in fr["bays"]}
            new_id = (max(existing_ids) + 1) if existing_ids else 1
            new_bay_def = {"id": new_id, "polygon": pts, "gt_occupied": None, "custom_roi": True}
            for fr in frames:
                fr["bays"].append(copy.deepcopy(new_bay_def))
                fr["gt_total"] = len(fr["bays"])
            if compact_2w:
                lane_cfg.setdefault("compact_ids", []).append(new_id)
            # Add to row_groups so it shows immediately on the 2D Parking Map
            target_rg = None
            for rg in lane_cfg.get("row_groups", []):
                if rg.get("label", "").startswith(row_label):
                    target_rg = rg
                    break
            if target_rg is None:
                target_rg = {"label": f"{row_label} (1)", "ids": [new_id]}
                lane_cfg.setdefault("row_groups", []).append(target_rg)
            else:
                target_rg["ids"].append(new_id)
                target_rg["label"] = f"{row_label} ({len(target_rg['ids'])})"
            self._save_roi_configs()
            cur_idx = self.lane_cursor.get(lane_id, 0) % len(frames)
            cur_fr = frames[cur_idx]
            model_to_use = self.model_id

        # Immediately check the newly drawn spot on the current camera image for instant accuracy!
        bay_entry = {
            "id": new_id,
            "status": "unknown",
            "confidence": 80,
            "vehicle_type": "none",
            "polygon": pts,
            "gt_occupied": None,
            "compact_2w": bool(compact_2w),
            "custom_roi": True,
            "stay_streak": 0,
            "just_changed": True,
            "check_status": "confirmed",
        }
        try:
            img_abs = os.path.join(BASE_DIR, cur_fr["image_path"])
            check = classify_calibrated_bays(img_abs, [new_bay_def], model_id=model_to_use, mode="contact_sheet")
            if check["bays"]:
                cb = check["bays"][0]
                bay_entry["status"] = cb["status"]
                bay_entry["confidence"] = cb["confidence"]
                bay_entry["vehicle_type"] = cb["vehicle_type"]
                bay_entry["stay_streak"] = 1 if cb["status"] == "occupied" else 0
                with self.lock:
                    self.total_cost_usd += float(check["bedrock"]["cost_usd"])
        except Exception as e:
            print(f"[ROI ADD] Instant check deferred for spot #{new_id}: {e}")

        with self.lock:
            snap = self.lane_latest.get(lane_id)
            if snap:
                snap["bays"].append(bay_entry)
                self._recompute_snapshot_metrics(lane_cfg, snap)
            self._save_state()

        if snap:
            self._broadcast("scan_complete", {"lane_id": lane_id, "snapshot": snap})
        return {"ok": True, "bay": bay_entry, "snapshot": snap}

    def delete_roi(self, lane_id: str, bay_id: Any = None, zone_id: Optional[str] = None, zone_type: str = "parking") -> Dict[str, Any]:
        target_zid = zone_id or (str(bay_id) if bay_id is not None and str(bay_id).upper().startswith("NP-") else None)
        if zone_type == "no_parking" or target_zid:
            zid = str(target_zid or bay_id)
            with self.lock:
                lane_cfg = self.get_lane_cfg(lane_id)
                before = len(lane_cfg.get("no_parking_zones", []))
                lane_cfg["no_parking_zones"] = [z for z in lane_cfg.get("no_parking_zones", []) if str(z.get("id")) != zid]
                if len(lane_cfg["no_parking_zones"]) == before:
                    raise KeyError(f"No-Parking zone {zid} not found in {lane_id}")
                self._save_roi_configs()
                snap = self.lane_latest.get(lane_id)
                if snap:
                    snap["no_parking_zones"] = [z for z in snap.get("no_parking_zones", []) if str(z.get("id")) != zid]
                    self._recompute_snapshot_metrics(lane_cfg, snap)
                self._save_state()
            if snap:
                self._broadcast("scan_complete", {"lane_id": lane_id, "snapshot": snap})
            return {"ok": True, "deleted_id": zid, "snapshot": snap}

        bid = int(bay_id)
        with self.lock:
            lane_cfg = self.get_lane_cfg(lane_id)
            frames = self.sample_frames.get(lane_id, [])
            removed = False
            for fr in frames:
                before = len(fr["bays"])
                fr["bays"] = [b for b in fr["bays"] if int(b["id"]) != bid]
                if len(fr["bays"]) != before:
                    removed = True
                fr["gt_total"] = len(fr["bays"])
            if not removed:
                raise KeyError(f"Spot #{bid} not found in {lane_id}")
            if "compact_ids" in lane_cfg:
                lane_cfg["compact_ids"] = [i for i in lane_cfg["compact_ids"] if int(i) != bid]
            new_groups = []
            for rg in lane_cfg.get("row_groups", []):
                ids = [i for i in rg["ids"] if int(i) != bid]
                if ids:
                    if rg.get("label", "").startswith("Custom Added Spots"):
                        rg["label"] = f"Custom Added Spots ({len(ids)})"
                    rg["ids"] = ids
                    new_groups.append(rg)
            lane_cfg["row_groups"] = new_groups
            self._save_roi_configs()

            snap = self.lane_latest.get(lane_id)
            if snap:
                snap["bays"] = [b for b in snap["bays"] if int(b["id"]) != bid]
                self._recompute_snapshot_metrics(lane_cfg, snap)
            self._save_state()

        if snap:
            self._broadcast("scan_complete", {"lane_id": lane_id, "snapshot": snap})
        return {"ok": True, "deleted_id": bid, "snapshot": snap}

    def reset_lane_rois(self, lane_id: str) -> Dict[str, Any]:
        with self.lock:
            orig_frames = self._orig_sample_frames.get(lane_id)
            orig_cfg = next((l for l in self._orig_lanes_cfg["lanes"] if l["id"] == lane_id), None)
            if not orig_frames or not orig_cfg:
                raise KeyError(f"Unknown lane: {lane_id}")
            self.sample_frames[lane_id] = copy.deepcopy(orig_frames)
            for idx, l in enumerate(self.lanes_cfg["lanes"]):
                if l["id"] == lane_id:
                    self.lanes_cfg["lanes"][idx] = copy.deepcopy(orig_cfg)
                    break
            self._save_roi_configs()
            self.lane_latest.pop(lane_id, None)
            self._save_state()
        snap = self.scan_lane(lane_id, advance=False, reason="reset_rois")
        return {"ok": True, "snapshot": snap}

    def add_upload_roi(self, upload_id: str, polygon: Any) -> Dict[str, Any]:
        pts = self._validate_polygon(polygon)
        with self.lock:
            up = next((u for u in self.custom_uploads if u.get("upload_id") == upload_id), None)
            if not up:
                raise KeyError("Uploaded photo not found.")
            existing_ids = {int(b["id"]) for b in up.get("bays", [])}
            new_id = (max(existing_ids) + 1) if existing_ids else 1
            save_name = os.path.basename(up["image_url"])
            img_abs = os.path.join(UPLOAD_DIR, save_name)
            model_to_use = self.model_id

        bay_entry = {
            "id": new_id,
            "status": "unknown",
            "confidence": 80,
            "vehicle_type": "none",
            "polygon": pts,
            "gt_occupied": None,
            "custom_roi": True,
        }
        try:
            check = classify_calibrated_bays(img_abs, [{"id": new_id, "polygon": pts}], model_id=model_to_use, mode="contact_sheet")
            if check["bays"]:
                cb = check["bays"][0]
                bay_entry["status"] = cb["status"]
                bay_entry["confidence"] = cb["confidence"]
                bay_entry["vehicle_type"] = cb["vehicle_type"]
                with self.lock:
                    self.total_cost_usd += float(check["bedrock"]["cost_usd"])
        except Exception as e:
            print(f"[UPLOAD ROI ADD] Check deferred for spot #{new_id}: {e}")
        bay_entry["reason"] = self._explain_bay(bay_entry)

        with self.lock:
            up["bays"].append(bay_entry)
            self._recompute_upload_metrics(up)
            self._save_state()
        return {"ok": True, "bay": bay_entry, "result": up}

    def delete_upload_roi(self, upload_id: str, bay_id: int) -> Dict[str, Any]:
        bid = int(bay_id)
        with self.lock:
            up = next((u for u in self.custom_uploads if u.get("upload_id") == upload_id), None)
            if not up:
                raise KeyError("Uploaded photo not found.")
            up["bays"] = [b for b in up.get("bays", []) if int(b["id"]) != bid]
            self._recompute_upload_metrics(up)
            self._save_state()
        return {"ok": True, "deleted_id": bid, "result": up}

    def _recompute_upload_metrics(self, up: Dict[str, Any]) -> None:
        bays = up.get("bays", [])
        avail = sum(1 for b in bays if b.get("status") == "available")
        occ = sum(1 for b in bays if b.get("status") == "occupied")
        tot = len(bays)
        up["available_count"] = avail
        up["occupied_count"] = occ
        up["total_count"] = tot
        up["occupancy_pct"] = round((occ / float(tot)) * 100.0, 1) if tot else 0.0
        up["avg_confidence"] = round(sum(float(b.get("confidence", 0)) for b in bays) / float(tot), 1) if tot else 0.0
        up["scene_notes"] = self._build_consistent_summary(avail, tot, [])
        for b in bays:
            b["reason"] = self._explain_bay(b)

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
                if b["stay_streak"] >= self.overstay_threshold:
                    long_stay_ids.append(bid)

            # Check No-Parking zones separately (excluded from parking capacity counts)
            np_defs = lane_cfg.get("no_parking_zones", [])
            prev_np_map = {str(z["id"]): z for z in (prev_latest.get("no_parking_zones", []) if prev_latest else [])}
            np_results: List[Dict[str, Any]] = []
            np_cost = 0.0
            if np_defs:
                try:
                    pseudo_bays = [{"id": 900 + i + 1, "polygon": z["polygon"]} for i, z in enumerate(np_defs)]
                    np_chk = classify_calibrated_bays(image_path=img_abs, bays=pseudo_bays, model_id=model_to_use, mode="contact_sheet")
                    np_cost = float(np_chk["bedrock"]["cost_usd"])
                    by_pid = {int(b["id"]): b for b in np_chk["bays"]}
                    for i, z in enumerate(np_defs):
                        cb = by_pid.get(900 + i + 1, {})
                        st = "violation" if cb.get("status") == "occupied" else ("clear" if cb.get("status") == "available" else "unknown")
                        prev_z = prev_np_map.get(str(z["id"]))
                        streak = (int(prev_z.get("stay_streak", 0)) + 1) if (st == "violation" and prev_z and prev_z.get("status") == "violation") else (1 if st == "violation" else 0)
                        np_results.append({
                            "id": z["id"],
                            "name": z.get("name", f"No-Parking Zone {z['id']}"),
                            "zone_type": "no_parking",
                            "polygon": z["polygon"],
                            "status": st,
                            "confidence": int(cb.get("confidence", 0)),
                            "vehicle_type": cb.get("vehicle_type", "none"),
                            "stay_streak": streak,
                            "custom_roi": bool(z.get("custom_roi", False)),
                            "check_status": "confirmed" if int(cb.get("confidence", 0)) >= 85 else "auto_resolved",
                        })
                except Exception as e:
                    print(f"[NP SCAN] Deferred No-Parking check for {lane_id}: {e}")
                    for z in np_defs:
                        np_results.append({
                            "id": z["id"],
                            "name": z.get("name", f"No-Parking Zone {z['id']}"),
                            "zone_type": "no_parking",
                            "polygon": z["polygon"],
                            "status": "unknown",
                            "confidence": 0,
                            "vehicle_type": "none",
                            "stay_streak": 0,
                            "custom_roi": bool(z.get("custom_roi", False)),
                            "check_status": "pending",
                        })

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
                "scene_notes": self._build_consistent_summary(res["available_count"], res["total_count"], best_cluster),
                "visibility": self._reconcile_visibility(fr["weather"], res["visibility"]),
                "recommended_cluster": best_cluster,
                "bays": res["bays"],
                "no_parking_zones": np_results,
                "auto_alerts": auto_alerts,
                "gt_empty": fr["gt_empty"],
                "gt_occupied": fr["gt_occupied"],
                "gt_eval": gt_eval,
                "bedrock": res["bedrock"],
            }
            self._recompute_snapshot_metrics(lane_cfg, snap)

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
                self.total_cost_usd += float(res["bedrock"]["cost_usd"]) + np_cost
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
                "scene_notes": self._build_consistent_summary(res["available_count"], res["total_count"], []),
                "visibility": res["visibility"],
                "bays": res["bays"],
                "bedrock": res["bedrock"],
            }
            self._recompute_upload_metrics(result)
            with self.lock:
                self.custom_uploads.append(result)
                self.custom_uploads = self.custom_uploads[-10:]
                self.total_scans_completed += 1
                self.total_cost_usd += float(res["bedrock"]["cost_usd"]) + np_cost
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
        overstay_threshold: Optional[int] = None,
        np_alert_threshold: Optional[int] = None,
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
            dirty = False
            if overstay_threshold is not None:
                self.overstay_threshold = max(2, min(10, int(overstay_threshold)))
                dirty = True
            if np_alert_threshold is not None:
                self.np_alert_threshold = max(1, min(5, int(np_alert_threshold)))
                dirty = True
            if dirty:
                for lane in self.lanes_cfg["lanes"]:
                    snap = self.lane_latest.get(lane["id"])
                    if snap:
                        self._recompute_snapshot_metrics(lane, snap)
                self._save_state()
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
                "overstay_threshold": self.overstay_threshold,
                "np_alert_threshold": self.np_alert_threshold,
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
            all_notifications: List[Dict[str, Any]] = []
            for lane in self.lanes_cfg["lanes"]:
                lid = lane["id"]
                snap = self.lane_latest.get(lid)
                if snap:
                    self._recompute_snapshot_metrics(lane, snap)
                    all_notifications.extend(snap.get("notifications", []))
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
                        "latest": snap,
                        "history": self.lane_history.get(lid, []),
                    }
                )
            sev_rank = {"critical": 0, "high": 1, "watch": 2, "warning": 3}
            all_notifications.sort(key=lambda n: (sev_rank.get(n.get("severity"), 9), -int(n.get("stay_streak", 0))))
            return {
                "city": self.lanes_cfg["city"],
                "project": self.lanes_cfg["project"],
                "brand": self.lanes_cfg["brand"],
                "usd_to_inr": USD_TO_INR,
                "models": MODEL_PRICING,
                "meta": self.get_status_meta(),
                "lanes": lanes_payload,
                "notifications": all_notifications,
                "rollout_phases": self.lanes_cfg.get("rollout_phases", []),
                "benchmark": benchmark,
                "citizen_reports": self.citizen_reports[-20:],
                "custom_uploads": self.custom_uploads[-5:],
            }
