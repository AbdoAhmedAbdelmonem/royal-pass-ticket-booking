"""Resilient CockroachDB psycopg3 database layer.

Implements:
- Primary routing through the HAProxy / TCP Load Balancer (:26250)
- Automatic multi-node connection failover (:26257, :26258, :26259)
- CockroachDB SERIALIZABLE transaction retry loop (SQLSTATE 40001)
  with exponential backoff and jitter
"""

from __future__ import annotations

import os
import random
import time
from dataclasses import dataclass
from typing import Any, Callable, Sequence, TypeVar
from urllib.parse import urlparse

import psycopg
from psycopg.rows import dict_row

T = TypeVar("T")

PRIMARY_LB_DSN = os.environ.get(
    "DATABASE_URL",
    "postgresql://root@127.0.0.1:26250/ticket_booking?sslmode=disable",
)

DEFAULT_FAILOVER_DSNS: tuple[str, ...] = (
    PRIMARY_LB_DSN,
    "postgresql://root@127.0.0.1:26257/ticket_booking?sslmode=disable",
    "postgresql://root@127.0.0.1:26258/ticket_booking?sslmode=disable",
    "postgresql://root@127.0.0.1:26259/ticket_booking?sslmode=disable",
)


@dataclass
class TxMetadata:
    """Observability metadata captured for every transaction execution."""

    serving_node: int | None
    dsn_used: str
    retries: int
    failovers: int
    duration_ms: float


def _connect_kwargs(dsn: str) -> dict[str, Any]:
    parsed = urlparse(dsn)
    kwargs: dict[str, Any] = {
        "connect_timeout": 2,
        "row_factory": dict_row,
        "options": "-c statement_timeout=2500",
    }
    if parsed.hostname == "localhost" and "hostaddr=" not in (parsed.query or ""):
        kwargs["hostaddr"] = "127.0.0.1"
    return kwargs


def is_retryable_serialization_error(exc: BaseException) -> bool:
    """Return True if exc is CockroachDB SQLSTATE 40001, restart signal, or idempotency race."""
    sqlstate = getattr(exc, "sqlstate", None)
    if sqlstate == "40001":
        return True
    if isinstance(exc, psycopg.errors.SerializationFailure):
        return True
    msg = str(exc).lower()
    if sqlstate == "23505" and "idempotency_key" in msg:
        return True
    return "restart transaction" in msg or "retry_serializable" in msg or "40001" in msg


def is_connection_error(exc: BaseException) -> bool:
    """Return True when a node/socket connection broke and failover should rotate."""
    return isinstance(exc, (psycopg.OperationalError, psycopg.InterfaceError))


def run_with_retry(
    fn: Callable[[psycopg.Connection[dict[str, Any]], int], T],
    dsns: Sequence[str] = DEFAULT_FAILOVER_DSNS,
    max_retries: int = 8,
) -> tuple[T, TxMetadata]:
    """Execute `fn(conn, retry_count)` inside a SERIALIZABLE CockroachDB transaction.

    Handles both:
    - SQLSTATE 40001 serialization conflicts (exponential backoff + jitter)
    - Node/load-balancer connection failures (automatic failover across endpoints)
    """
    candidates = list(dict.fromkeys(dsns))
    if not candidates:
        candidates = list(DEFAULT_FAILOVER_DSNS)

    t0 = time.perf_counter()
    serialization_retries = 0
    failover_count = 0
    endpoint_idx = 0
    last_exc: BaseException | None = None

    for attempt in range(max_retries + len(candidates)):
        dsn = candidates[endpoint_idx % len(candidates)]
        try:
            with psycopg.connect(dsn, **_connect_kwargs(dsn)) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute("SELECT crdb_internal.node_id() AS node_id")
                        node_row = cur.fetchone()
                        node_id = int(node_row["node_id"]) if node_row else None
                    result = fn(conn, serialization_retries)
                duration_ms = round((time.perf_counter() - t0) * 1000, 2)
                return result, TxMetadata(
                    serving_node=node_id,
                    dsn_used=dsn,
                    retries=serialization_retries,
                    failovers=failover_count,
                    duration_ms=duration_ms,
                )
        except Exception as exc:
            last_exc = exc
            if is_retryable_serialization_error(exc):
                if serialization_retries >= max_retries:
                    raise
                serialization_retries += 1
                backoff = min(0.5, 0.02 * (2 ** min(serialization_retries, 5))) + random.uniform(0.005, 0.025)
                time.sleep(backoff)
                continue

            if is_connection_error(exc):
                if failover_count >= len(candidates) * 2:
                    raise
                failover_count += 1
                endpoint_idx += 1
                time.sleep(0.03)
                continue

            raise

    if last_exc is not None:
        raise last_exc
    raise RuntimeError("Transaction retry loop exited unexpectedly")
