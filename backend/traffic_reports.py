"""Resources shared by advertising and organic traffic reports only."""
from concurrent.futures import Future
from contextlib import contextmanager, nullcontext
from dataclasses import dataclass
from heapq import merge
from itertools import groupby
from operator import itemgetter
import json
import threading
import time

from fastapi import HTTPException


# Both report types run in the same web process. Reserve capacity for short
# queries even when several people request annual reports at the same time.
_SCANS = threading.BoundedSemaphore(2)
_LARGE_SCANS = threading.BoundedSemaphore(1)
_LARGE_EVENTS = 50_000
_LIVE_SECONDS = 3


@contextmanager
def report_connection(db):
    # The cache stamp and aggregation must observe the very same snapshot.
    with db.connect() as con:
        con.execute("PRAGMA temp_store=FILE")
        con.execute("PRAGMA cache_size=-8192")
        con.execute("BEGIN")
        yield con


@contextmanager
def _slot(gate):
    if not gate.acquire(timeout=10):
        raise HTTPException(503, "统计查询繁忙，请稍后重试或缩小日期范围")
    try:
        yield
    finally:
        gate.release()


@dataclass(frozen=True)
class _Entry:
    scope: object
    created: float
    events: int
    encoded: bytes


class ReportCache:
    """Merge identical requests and limit both the number and size of saved results."""
    def __init__(self, max_entries=32, ttl=30.0, max_bytes=8 * 1024 * 1024):
        self.max_entries = max_entries
        self.max_bytes = max_bytes
        self.size = 0
        self.ttl = ttl
        self.lock = threading.Lock()
        self.entries = {}
        self.pending = {}

    def get(self, key, scope, compute, *, events, live):
        # Only coalesce writes for busy live reports. Permissions are always
        # part of the stamp, including within this short refresh window.
        now = time.monotonic()
        busy = live and events >= _LARGE_EVENTS
        revision = ("live", int(now / _LIVE_SECONDS)) if busy else ("events", events)
        flight = (key, scope, revision)
        with self.lock:
            hit = self.entries.get(key)
            if (hit and hit.scope == scope and now - hit.created < self.ttl
                    and (hit.events == events or (busy and hit.events < events and now - hit.created < _LIVE_SECONDS))):
                encoded = hit.encoded
            else:
                encoded = None
                pending = self.pending.get(flight)
                if pending is None:
                    self.pending[flight] = work = Future()
        if encoded is not None:
            return json.loads(encoded)
        if pending is not None:
            return json.loads(pending.result())
        try:
            large = _slot(_LARGE_SCANS) if events >= _LARGE_EVENTS else nullcontext()
            with large, _slot(_SCANS):
                result = compute()
            encoded = json.dumps(result, ensure_ascii=False, separators=(",", ":")).encode()
            with self.lock:
                current = self.entries.get(key)
                if (not current or current.created <= now) and len(encoded) <= self.max_bytes:
                    if current:
                        self.size -= len(self.entries.pop(key).encoded)
                    while self.entries and (len(self.entries) >= self.max_entries or self.size + len(encoded) > self.max_bytes):
                        self.size -= len(self.entries.pop(next(iter(self.entries))).encoded)
                    self.entries[key] = _Entry(scope, now, events, encoded)
                    self.size += len(encoded)
            work.set_result(encoded)
            return result
        except BaseException as exc:
            work.set_exception(exc)
            raise
        finally:
            with self.lock:
                self.pending.pop(flight, None)


def visitor_rows(con, days, sql, params):
    """Merge index-ordered daily streams, keeping at most one row per day."""
    # The query returns visitor first. All rows for one visitor are consecutive,
    # even if the same browser visited different pages or changed traffic class.
    streams = (con.execute(sql, (day, *params)) for day in sorted(days))
    rows = merge(*streams, key=itemgetter(0))
    # Repeated views of the same ad/slot require just one UV update.
    return (row for row, _ in groupby(rows))


class Visitors:
    """Count exact distinct visitors per group on a visitor-ordered stream."""
    def __init__(self):
        self.groups = {}

    def add(self, key, visitor):
        group = self.groups.get(key)
        if group is None:
            self.groups[key] = [visitor, 1]
        elif group[0] != visitor:
            group[0] = visitor
            group[1] += 1

    def __getitem__(self, key):
        group = self.groups.get(key)
        return group[1] if group else 0
