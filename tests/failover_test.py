"""Connection failover verification and live node-down chaos runner.

Usage:
  python tests/failover_test.py                # Automated endpoint failover verification
  python tests/failover_test.py --chaos-loop   # 25s continuous loop while you stop/restart a node
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.booking_service import list_events
from backend.db import DEFAULT_FAILOVER_DSNS


def test_automatic_endpoint_failover() -> dict:
    """Verify run_with_retry transparently fails over past dead/unreachable endpoints."""
    broken_then_live = (
        "postgresql://root@127.0.0.1:26299/ticket_booking?sslmode=disable",  # Dead port
        "postgresql://root@127.0.0.1:26298/ticket_booking?sslmode=disable",  # Dead port
        *DEFAULT_FAILOVER_DSNS,
    )
    events, meta = list_events(dsns=broken_then_live)
    assert len(events) >= 1
    assert meta.failovers == 2, f"Expected 2 failovers, got {meta.failovers}"
    assert meta.dsn_used == DEFAULT_FAILOVER_DSNS[0]
    return {
        "ok": True,
        "failovers_handled": meta.failovers,
        "recovered_dsn": meta.dsn_used,
        "serving_node": meta.serving_node,
        "duration_ms": meta.duration_ms,
        "events_read": len(events),
    }


def run_chaos_loop(seconds: int = 25) -> None:
    """Continuous query stream for live node-down stress demonstration."""
    print(f"Starting {seconds}s continuous workload via Load Balancer + Failover...")
    print("Tip: Stop 1 CockroachDB node now and watch transactions keep succeeding.\n")
    end_at = time.time() + seconds
    ok_count = 0
    err_count = 0
    total_failovers = 0
    tick = 0
    while time.time() < end_at:
        tick += 1
        try:
            events, meta = list_events()
            ok_count += 1
            total_failovers += meta.failovers
            print(
                f"[{tick:02d}] OK events={len(events)} node={meta.serving_node} "
                f"failovers={meta.failovers} latency={meta.duration_ms}ms"
            )
        except Exception as exc:
            err_count += 1
            print(f"[{tick:02d}] ERR {exc}")
        time.sleep(0.5)

    print(
        f"\nChaos Summary: succeeded={ok_count}, failed={err_count}, total_failovers={total_failovers}"
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--chaos-loop", action="store_true")
    parser.add_argument("--seconds", type=int, default=25)
    args = parser.parse_args()

    if args.chaos_loop:
        run_chaos_loop(args.seconds)
    else:
        print(json.dumps(test_automatic_endpoint_failover(), indent=2))
