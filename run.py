"""Single-command launcher for ParkPulse Nagpur (Powered by Streamux AI)."""
import os
import sys

from app.config import get_aws_region, get_bedrock_model_id, get_scan_interval, load_bedrock_api_key
from app.server import create_server


def main() -> None:
    host = os.environ.get("HOST", "127.0.0.1")
    port = int(os.environ.get("PORT", "8080"))
    has_key = bool(load_bedrock_api_key())

    print("=" * 64)
    print("  ParkPulse Nagpur  |  Powered by Streamux AI")
    print("=" * 64)
    print(f"  Dashboard       : http://{host}:{port}/")
    print(f"  Simple Driver   : http://{host}:{port}/driver")
    print(f"  Bedrock Region  : {get_aws_region()}")
    print(f"  Model Profile   : {get_bedrock_model_id()}")
    print(f"  Scan Interval   : {get_scan_interval()}s (every 1 minute)")
    print(f"  Bedrock Key     : {'CONFIGURED' if has_key else 'MISSING — check .env or CSV'}")
    print("=" * 64)
    sys.stdout.flush()

    server = create_server(host=host, port=port)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down ParkPulse Nagpur...")
        server.shutdown()


if __name__ == "__main__":
    main()
