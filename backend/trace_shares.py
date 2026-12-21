"""Read-only fingerprint snapshots shared by the two site servers."""
from contextlib import closing
import json
from pathlib import Path
import re
import secrets
import sqlite3
import time
from . import share_stats

MAX_BYTES = 48 * 1024
LIFETIME = 365 * 86400
MAX_ACTIVE = 50000
HEADERS = {"Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow"}
ROOT = Path(__file__).resolve().parents[1]


class ShareError(Exception):
    def __init__(self, status, message):
        self.status = status
        super().__init__(message)


def require(condition):
    if not condition:
        raise ShareError(422, "分享摘要格式有误，请刷新后重试。")


def fields(item, *, texts="", counts="", flags="", scores="", children=()):
    require(isinstance(item, dict))
    allowed = set((texts + " " + counts + " " + flags + " " + scores).split()) | set(children)
    require(item.keys() <= allowed)
    for key in texts.split():
        value = item.get(key, "")
        require(isinstance(value, str) and len(value) <= 200 and value.isprintable())
        require(not re.search(r"(?i)https?://|sk-[a-z0-9_-]{12,}|bearer\s|api[_-]?key\s*[=:]", value))
    for key in counts.split():
        value = item.get(key)
        require(value is None or type(value) is int and 0 <= value <= 100000)
    for key in flags.split():
        require(type(item.get(key, False)) is bool)
    for key in scores.split():
        value = item.get(key)
        require(value is None or type(value) in (int, float) and 0 <= value <= 1)


def validate(data):
    require(isinstance(data, dict))
    if data.get("kind") == "trend":
        require(set(data) == {"kind", "points"})
        points = data["points"]
        require(isinstance(points, list) and 1 <= len(points) <= 50)
        for p in points:
            fields(p, texts="at claimed", flags="changed", scores="score", counts="series")
            require(set(p) == {"at", "claimed", "changed", "score", "series"} and
                    p["series"] is not None and p["series"] <= 51)
        return
    require(set(data) == {"kind", "result"} and data["kind"] == "trace")
    r = data["result"]
    fields(r, texts="at method engine claimed prediction prediction_name family_prediction_name decision "
                    "accepted_model baseline_model built_at reference_model coverage reject_reason_zh",
           counts="model_count used_outputs target_outputs", flags="known reference_only",
           scores="probability family_probability unknown_probability split_half_jsd",
           children=("results", "diagnostics", "reference_comparison"))
    require(r.get("method") in ("api", "manual") and r.get("prediction"))
    require(isinstance(r.get("results"), list) and len(r["results"]) <= (7 if r.get("engine") == "one-token" else 5))
    for row in r["results"]:
        fields(row, texts="model display_name family_name", scores="probability jsd", children=("comparison",))
        fields(row.get("comparison", {}), counts="comparableCellCount")
    fields(r.get("reference_comparison", {}), texts="verdict", scores="meanJsd", counts="comparableCellCount")
    require(isinstance(r.get("diagnostics"), list) and len(r["diagnostics"]) <= 6)
    for sample in r["diagnostics"]:
        fields(sample, counts="index parsed_numbers", flags="accepted")
        require(sample.get("index") is not None)


def connect(directory):
    con = sqlite3.connect(Path(directory) / "trace-shares.sqlite3", timeout=5)
    con.execute("CREATE TABLE IF NOT EXISTS snapshots (code TEXT PRIMARY KEY, created INTEGER, payload TEXT)")
    con.execute("CREATE INDEX IF NOT EXISTS snapshots_created ON snapshots(created)")
    share_stats.initialize(con, time.time())
    return con


def create(directory, raw):
    if len(raw) > MAX_BYTES:
        raise ShareError(413, "分享摘要过大。")
    try:
        data = json.loads(raw)
    except (ValueError, RecursionError):
        raise ShareError(400, "无法读取分享摘要。") from None
    validate(data)
    payload = json.dumps(data, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    now = int(time.time())
    code = secrets.token_urlsafe(10)
    with closing(connect(directory)) as con, con:
        con.execute("DELETE FROM snapshots WHERE created <= ?", (now - LIFETIME,))
        if (con.execute("SELECT count(*) FROM snapshots WHERE created > ?", (now - 60,)).fetchone()[0] >= 120
                or con.execute("SELECT count(*) FROM snapshots").fetchone()[0] >= MAX_ACTIVE):
            raise ShareError(429, "分享请求较多，请稍后重试。")
        con.execute("INSERT INTO snapshots VALUES(?,?,?)", (code, now, payload))
        share_stats.increment(con, now, data["kind"], "short")
    return {"code": code, "expires": now + LIFETIME}


def event(directory, raw, client):
    if len(raw) > 512:
        raise ShareError(413, "统计请求过大。")
    if not share_stats.allowed(client):
        raise ShareError(429, "请求过于频繁。")
    try:
        data = json.loads(raw)
    except ValueError:
        data = None
    with closing(connect(directory)) as con, con:
        if not share_stats.record(con, int(time.time()), data, LIFETIME):
            raise ShareError(422, "无效的分享事件。")
    return {"ok": True}


def stats(directory, days, kind):
    if days not in share_stats.WINDOWS or kind not in ("all", *share_stats.KINDS):
        raise ShareError(422, "请选择有效的时间范围和报告类型。")
    with closing(connect(directory)) as con:
        return share_stats.summary(con, int(time.time()), days, kind, LIFETIME, MAX_ACTIVE)


def page(directory, code, *, headers=None, qr=False):
    row = None
    if re.fullmatch(r"[A-Za-z0-9_-]{14}", code):
        with closing(connect(directory)) as con:
            row = con.execute("SELECT payload FROM snapshots WHERE code=? AND created>?",
                              (code, int(time.time()) - LIFETIME)).fetchone()
            if row and headers is not None:
                source = share_stats.view_source(headers, qr)
                if source:
                    try:
                        con.execute("PRAGMA busy_timeout=200")
                        with con:
                            share_stats.increment(con, time.time(), json.loads(row[0])["kind"], source)
                    except sqlite3.Error:
                        pass  # A busy counter must never block access to an existing share.
    if not row:
        return 404, ('<!doctype html><meta charset="utf-8"><title>分享已失效</title>'
                     '<p>这条分享链接不存在或已过期。</p><a href="/trace.html">前往指纹检测</a>')
    # The payload is JSON data only. Never interpolate user content into markup.
    safe = row[0].replace("<", "\\u003c")
    html = (ROOT / "trace-history.html").read_text(encoding="utf-8")
    html = html.replace("<head>", '<head><base href="/">', 1)
    html = re.sub(r'<script src="js/privacy\.js[^"]*"></script>', "", html)
    html = html.replace("指纹历史检测记录 |", "指纹检测分享 |", 1)
    return 200, html.replace("<body>", '<body><script type="application/json" id="trace-snapshot">' +
                             safe + '</script>', 1)
