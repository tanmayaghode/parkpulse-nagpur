import base64
import json
import mimetypes
import os
import queue
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Optional
from urllib.parse import parse_qs, urlparse

from app.config import STATIC_DIR, UPLOAD_DIR
from app.scheduler import ParkingStateManager

STATE_MANAGER: Optional[ParkingStateManager] = None


def _safe_join(root: str, rel_path: str) -> Optional[str]:
    norm = os.path.normpath(rel_path).lstrip(os.sep)
    full = os.path.abspath(os.path.join(root, norm))
    if not full.startswith(os.path.abspath(root)):
        return None
    return full


class ParkPulseHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt: str, *args) -> None:
        # Suppress noisy SSE/polling access logs; print API mutations/errors
        msg = fmt % args
        if "GET /static/" in msg or "GET /api/state" in msg:
            return
        print(f"[HTTP] {self.address_string()} - {msg}")

    def _send_json(self, payload: dict, status: int = 200) -> None:
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _read_json_body(self) -> dict:
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            length = 0
        if length <= 0 or length > 20 * 1024 * 1024:
            return {}
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def _serve_file(self, full_path: str) -> None:
        if not full_path or not os.path.isfile(full_path):
            self.send_error(HTTPStatus.NOT_FOUND, "Not found")
            return
        ctype, _ = mimetypes.guess_type(full_path)
        if not ctype:
            ctype = "application/octet-stream"
        data = open(full_path, "rb").read()
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        if "/samples/" in full_path or "/brand/" in full_path:
            self.send_header("Cache-Control", "public, max-age=3600")
        else:
            self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path

        if path in ("/", "/index.html"):
            return self._serve_file(os.path.join(STATIC_DIR, "index.html"))
        if path in ("/driver", "/driver.html"):
            return self._serve_file(os.path.join(STATIC_DIR, "driver.html"))
        if path.startswith("/static/"):
            rel = path[len("/static/") :]
            return self._serve_file(_safe_join(STATIC_DIR, rel))
        if path.startswith("/api/uploads/"):
            rel = path[len("/api/uploads/") :]
            return self._serve_file(_safe_join(UPLOAD_DIR, rel))
        if path == "/api/health":
            return self._send_json({"ok": True, "meta": STATE_MANAGER.get_status_meta()})
        if path == "/api/state":
            return self._send_json(STATE_MANAGER.get_full_state())
        if path == "/api/events":
            return self._handle_sse()

        self.send_error(HTTPStatus.NOT_FOUND, "Not found")

    def _handle_sse(self) -> None:
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "keep-alive")
        self.send_header("X-Accel-Buffering", "no")
        self.end_headers()

        q = STATE_MANAGER.subscribe()
        try:
            hello = json.dumps(STATE_MANAGER.get_status_meta())
            self.wfile.write(f"event: tick\ndata: {hello}\n\n".encode("utf-8"))
            self.wfile.flush()
            while True:
                try:
                    msg = q.get(timeout=15.0)
                    data = json.dumps(msg["data"])
                    self.wfile.write(f"event: {msg['event']}\ndata: {data}\n\n".encode("utf-8"))
                    self.wfile.flush()
                except queue.Empty:
                    self.wfile.write(b": keepalive\n\n")
                    self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass
        finally:
            STATE_MANAGER.unsubscribe(q)

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path

        try:
            body = self._read_json_body()
        except Exception as e:
            return self._send_json({"error": f"Invalid JSON: {e}"}, 400)

        try:
            if path == "/api/scan":
                lane_id = body.get("lane_id") or STATE_MANAGER.active_lane_id
                advance = bool(body.get("advance", False))
                frame_index = body.get("frame_index")
                if frame_index is not None:
                    frame_index = int(frame_index)
                snap = STATE_MANAGER.scan_lane(
                    lane_id=lane_id,
                    advance=advance,
                    frame_index=frame_index,
                    reason="manual",
                    force_model=body.get("model_id"),
                    force_mode=body.get("mode"),
                )
                return self._send_json({"ok": True, "snapshot": snap, "meta": STATE_MANAGER.get_status_meta()})

            if path == "/api/scan-all":
                results = {}
                for lane in STATE_MANAGER.lanes_cfg["lanes"]:
                    lid = lane["id"]
                    results[lid] = STATE_MANAGER.scan_lane(lid, advance=bool(body.get("advance", False)), reason="manual_all")
                return self._send_json({"ok": True, "snapshots": results, "meta": STATE_MANAGER.get_status_meta()})

            if path == "/api/settings":
                meta = STATE_MANAGER.update_settings(
                    auto_enabled=body.get("auto_enabled"),
                    interval_seconds=body.get("interval_seconds"),
                    model_id=body.get("model_id"),
                    inference_mode=body.get("inference_mode"),
                    active_lane_id=body.get("active_lane_id"),
                    motion_threshold=body.get("motion_threshold"),
                    overstay_threshold=body.get("overstay_threshold"),
                    np_alert_threshold=body.get("np_alert_threshold"),
                )
                return self._send_json({"ok": True, "meta": meta})

            if path == "/api/upload":
                b64 = body.get("image_base64", "")
                if "," in b64:
                    b64 = b64.split(",", 1)[1]
                if not b64:
                    return self._send_json({"error": "Missing image_base64"}, 400)
                raw = base64.b64decode(b64)
                if len(raw) > 12 * 1024 * 1024:
                    return self._send_json({"error": "Image too large (max 12MB)"}, 400)
                res = STATE_MANAGER.analyze_upload(raw, body.get("filename", "upload.jpg"))
                return self._send_json({"ok": True, "result": res, "meta": STATE_MANAGER.get_status_meta()})

            if path == "/api/roi/add":
                out = STATE_MANAGER.add_roi(
                    lane_id=body.get("lane_id") or STATE_MANAGER.active_lane_id,
                    polygon=body.get("polygon", []),
                    compact_2w=bool(body.get("compact_2w", False)),
                    zone_type=str(body.get("zone_type", "parking")),
                    zone_name=str(body.get("zone_name", "")),
                )
                return self._send_json({**out, "meta": STATE_MANAGER.get_status_meta()})

            if path == "/api/roi/delete":
                out = STATE_MANAGER.delete_roi(
                    lane_id=body.get("lane_id") or STATE_MANAGER.active_lane_id,
                    bay_id=body.get("bay_id"),
                    zone_id=body.get("zone_id"),
                    zone_type=str(body.get("zone_type", "parking")),
                )
                return self._send_json({**out, "meta": STATE_MANAGER.get_status_meta()})

            if path == "/api/roi/reset":
                out = STATE_MANAGER.reset_lane_rois(
                    lane_id=body.get("lane_id") or STATE_MANAGER.active_lane_id,
                )
                return self._send_json({**out, "meta": STATE_MANAGER.get_status_meta()})

            if path == "/api/upload/roi/add":
                out = STATE_MANAGER.add_upload_roi(
                    upload_id=body["upload_id"],
                    polygon=body.get("polygon", []),
                )
                return self._send_json({**out, "meta": STATE_MANAGER.get_status_meta()})

            if path == "/api/upload/roi/delete":
                out = STATE_MANAGER.delete_upload_roi(
                    upload_id=body["upload_id"],
                    bay_id=int(body["bay_id"]),
                )
                return self._send_json({**out, "meta": STATE_MANAGER.get_status_meta()})

            if path == "/api/report":
                lane_id = body.get("lane_id") or STATE_MANAGER.active_lane_id
                bay_id = body.get("bay_id")
                if bay_id is not None:
                    bay_id = int(bay_id)
                rep = STATE_MANAGER.add_citizen_report(
                    lane_id=lane_id,
                    bay_id=bay_id,
                    issue=body.get("issue", "Blocked / Double-parked"),
                    note=body.get("note", ""),
                )
                return self._send_json({"ok": True, "report": rep})

            self.send_error(HTTPStatus.NOT_FOUND, "Not found")
        except Exception as e:
            print(f"[ERROR] POST {path}: {e}")
            return self._send_json({"error": str(e)}, 500)


def create_server(host: str = "127.0.0.1", port: int = 8080) -> ThreadingHTTPServer:
    global STATE_MANAGER
    STATE_MANAGER = ParkingStateManager()
    server = ThreadingHTTPServer((host, port), ParkPulseHandler)
    STATE_MANAGER.start()
    return server
