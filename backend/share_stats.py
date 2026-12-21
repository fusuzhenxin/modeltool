"""Daily sharing counters. No per-visitor or per-link analytics records."""
from datetime import datetime, timedelta, timezone
from functools import lru_cache
import json
from pathlib import Path
import re
import threading
import time

TZ = timezone(timedelta(hours=8))
KINDS = ("trace", "trend", "report", "public", "network")
METRICS = ("poster", "download", "copy", "short", "link_view", "qr_view")
WINDOWS = (7, 30, 90)
ROOT = Path(__file__).resolve().parents[1]


def day(ts):
    return datetime.fromtimestamp(ts, TZ).date().isoformat()


def initialize(con, now):
    if con.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='share_meta'").fetchone():
        return
    # Serialize first use and import only observable creations, before any expiry cleanup.
    with con:
        con.execute("BEGIN IMMEDIATE")
        con.execute("CREATE TABLE IF NOT EXISTS share_meta (id INTEGER PRIMARY KEY, started TEXT NOT NULL)")
        con.execute("""CREATE TABLE IF NOT EXISTS share_daily (
            day TEXT NOT NULL, kind TEXT NOT NULL, metric TEXT NOT NULL, model TEXT NOT NULL,
            n INTEGER NOT NULL, PRIMARY KEY(day, kind, metric, model)) WITHOUT ROWID""")
        if con.execute("INSERT OR IGNORE INTO share_meta VALUES (1,?)", (day(now),)).rowcount:
            con.execute("""INSERT INTO share_daily
                SELECT date(created,'unixepoch','+8 hours'), json_extract(payload,'$.kind'), 'short','', count(*)
                FROM snapshots GROUP BY 1,2""")


@lru_cache(maxsize=1)
def catalog():
    # Only public catalog IDs can outlive the snapshot. Never retain a free-form model override.
    bank = json.loads((ROOT / "data/lm-fingerprint-bank.json").read_text("utf-8"))
    ids = {m["id"] for m in bank["models"]}
    ids.update(bank.get("aliases", {}))
    tokens = json.loads((ROOT / "data/token-reference-samples.json").read_text("utf-8"))["models"]
    ids.update(tokens)
    ids.update(k.split("/")[-1] for k in tokens)
    presets = (ROOT / "js/data.js").read_text("utf-8").partition("models: [")[2].partition("]")[0]
    ids.update(re.findall(r'\bid:\s*"([^"]+)"', presets))
    return {k.lower(): k for k in ids}


def increment(con, ts, kind, metric, models=()):
    keys = {""}  # An empty model is the overall count, independent of the number of trend points.
    if models and metric in ("poster", "copy"):
        known = catalog()
        keys.update(known.get(m.strip().lower(), "") for m in models)
    today = day(ts)
    con.executemany("""INSERT INTO share_daily VALUES (?,?,?,?,1)
        ON CONFLICT(day,kind,metric,model) DO UPDATE SET n=n+1""",
        [(today, kind, metric, key) for key in keys])


def view_source(headers, qr):
    purpose = (headers.get("purpose", "") + headers.get("sec-purpose", "")).lower()
    if (headers.get("sec-fetch-dest", "document") != "document"
            or "prefetch" in purpose or "preview" in purpose or "prerender" in purpose
            or re.search(r"bot\b|spider|crawler|preview|facebookexternalhit", headers.get("user-agent", ""), re.I)):
        return None
    return "qr_view" if qr else "link_view"


# Bound reporting bursts without writing IPs, browser IDs or cookies to the analytics database.
_lock = threading.Lock()
_buckets = {}
_minute = -1


def allowed(client):
    global _minute
    minute = int(time.monotonic() // 60)
    with _lock:
        if _minute != minute:
            _buckets.clear()
            _minute = minute
        key = hash(client)
        if key not in _buckets and len(_buckets) >= 20000:
            return False
        _buckets[key] = _buckets.get(key, 0) + 1
        return _buckets[key] <= 180


def record(con, ts, data, lifetime):
    if (not isinstance(data, dict) or data.keys() - {"kind", "metric", "code", "model"}
            or not all(isinstance(v, str) and len(v) <= 100 for v in data.values())):
        return False
    kind, metric = data.get("kind"), data.get("metric")
    if kind not in KINDS or metric not in METRICS or metric == "short":
        return False
    models = []
    if "code" in data:
        if (kind not in ("trace", "trend") or metric not in ("poster", "download", "copy")
                or "model" in data or not re.fullmatch(r"[\w-]{14}", data["code"], re.ASCII)):
            return False
        row = con.execute("SELECT payload FROM snapshots WHERE code=? AND created>?",
                          (data["code"], ts - lifetime)).fetchone()
        if not row:
            return False
        snapshot = json.loads(row[0])
        if kind != snapshot["kind"]:
            return False
        rows = snapshot["points"] if kind == "trend" else [snapshot["result"]]
        models = [r.get("claimed", "") for r in rows]
    elif kind in ("trace", "trend"):
        # QR-free fallback posters and previously issued long fingerprint links.
        if "model" in data or not (metric in ("poster", "download") or (kind, metric) == ("trace", "link_view")):
            return False
    elif "model" in data:
        if kind == "network" or metric not in ("poster", "copy") or data["model"].lower() not in catalog():
            return False
        models = [data["model"]]
    increment(con, ts, kind, metric, models)
    return True


def summary(con, ts, days, kind, lifetime, limit):
    today = datetime.fromtimestamp(ts, TZ).date()
    dates = [(today - timedelta(days=i)).isoformat() for i in reversed(range(days))]
    daily = {d: dict.fromkeys(METRICS, 0) for d in dates}
    total = dict.fromkeys(METRICS, 0)
    con.execute("BEGIN")
    started = con.execute("SELECT started FROM share_meta WHERE id=1").fetchone()[0]
    for dt, metric, count in con.execute("""SELECT day,metric,sum(n) FROM share_daily
            WHERE model='' AND (?='all' OR kind=?) GROUP BY day,metric""", (kind, kind)):
        total[metric] += count
        if dt in daily:
            daily[dt][metric] = count
    ranking = [{"model": model, "poster": posters, "copy": copies} for model, posters, copies in con.execute("""
        SELECT model, sum(CASE WHEN metric='poster' THEN n ELSE 0 END),
                      sum(CASE WHEN metric='copy' THEN n ELSE 0 END)
        FROM share_daily WHERE model<>'' AND day BETWEEN ? AND ? AND (?='all' OR kind=?)
        GROUP BY model ORDER BY sum(n) DESC, model LIMIT 10""", (dates[0], dates[-1], kind, kind))]
    active = con.execute("SELECT count(*) FROM snapshots WHERE created>?", (ts - lifetime,)).fetchone()[0]
    size = con.execute("PRAGMA page_size").fetchone()[0] * con.execute("PRAGMA page_count").fetchone()[0]
    return {"kind": kind, "days": days, "started": started, "today": daily[dates[-1]], "yesterday": daily[dates[-2]],
            "total": total, "trend": [{"day": dt, **counts} for dt, counts in daily.items()], "ranking": ranking,
            "storage": {"active": active, "limit": limit, "bytes": size, "lifetime_days": lifetime // 86400}}
