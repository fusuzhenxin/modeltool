"""Organic station discovery events. No advertising records or counters are written."""
from __future__ import annotations

from collections import defaultdict
import csv
import io
import json
import math
import re
import secrets
import threading
from datetime import date, datetime, timedelta
from typing import Annotated, Literal
from urllib.parse import parse_qs, urlsplit

from cryptography.fernet import InvalidToken
from fastapi import Depends, HTTPException, Request, Response
from pydantic import Field

from .ad_analytics import classify, visitor_hash
from .core import TZ, now
from .models import StrictModel
from .traffic_reports import ReportCache, Visitors, report_connection, visitor_rows

COOKIE = "modeltool_station_visitor"
PAGES = {"daily": "中转日报", "stability": "稳定性观察", "directory": "中转站列表"}
PLACEMENTS = {"daily_card": "日报站点卡片", "directory_card": "完整列表站点卡片",
              "stability_ranked": "稳定性 · 样本充分榜", "stability_observing": "稳定性 · 新站观察区"}
ALLOWED = {"daily": {"daily_card"}, "directory": {"directory_card"},
           "stability": {"stability_ranked", "stability_observing"}}
Traffic = Literal["clean", "all", "automated", "internal", "unknown"]


class TicketRequest(StrictModel):
    page: Literal["daily", "stability", "directory"]
    station_ids: list[Annotated[str, Field(min_length=1, max_length=100)]] = Field(min_length=1, max_length=100)


class Event(StrictModel):
    token: str = Field(min_length=20, max_length=2000)
    view_id: str = Field(pattern=r"^[a-zA-Z0-9_-]{16,80}$")
    page: Literal["daily", "stability", "directory"]
    placement: Literal["daily_card", "directory_card", "stability_ranked", "stability_observing"]
    kind: Literal["impression", "outbound", "profile", "report", "details"]
    automated: bool = False


class Batch(StrictModel):
    events: list[Event] = Field(min_length=1, max_length=20)


def same_origin(request, page=None):
    if request.headers.get("origin") != str(request.base_url).rstrip("/"):
        raise HTTPException(403, "不允许跨站统计")
    if page:
        ref = urlsplit(request.headers.get("referer", ""))
        expected = "/stations.html" if page == "directory" else "/relays.html"
        stability = parse_qs(ref.query).get("view", [""])[0] == "stability"
        if (ref.netloc != request.url.netloc or ref.scheme != request.url.scheme or ref.path != expected
                or page != "directory" and stability != (page == "stability")):
            raise HTTPException(403, "统计页面不匹配")


def measures(impressions=0, outbound=0, profile=0, report=0, details=0, visitors=0, outbound_visitors=0):
    impressions, outbound = impressions or 0, outbound or 0
    profile, report, details = profile or 0, report or 0, details or 0
    visitors, outbound_visitors = visitors or 0, outbound_visitors or 0
    return {
        "impressions": impressions, "outbound": outbound, "profile": profile,
        "report": report, "details": details, "visitors": visitors,
        "outbound_visitors": outbound_visitors,
        "internal_clicks": profile + report + details,
        "ctr": round(outbound / impressions * 100, 2) if impressions else None,
    }


_SCHEMA_LOCK = threading.Lock()


def ensure_schema(db):
    if getattr(db, "_station_traffic_ready", False):
        return
    with _SCHEMA_LOCK:
        if getattr(db, "_station_traffic_ready", False):
            return
        with db.connect() as con:
            objects = {(row[0], row[1]) for row in con.execute(
                "SELECT type,name FROM sqlite_master WHERE name IN "
                "('station_traffic_meta','station_traffic','station_traffic_stations','station_traffic_daily',"
                "'station_traffic_cover','station_traffic_report','station_traffic_rate','station_traffic_rollup_insert')")}
            ready = (
                {("table", "station_traffic_meta"), ("table", "station_traffic"),
                 ("table", "station_traffic_stations"), ("table", "station_traffic_daily"),
                 ("index", "station_traffic_cover"), ("index", "station_traffic_rate"),
                 ("trigger", "station_traffic_rollup_insert")} <= objects
                and ("index", "station_traffic_report") not in objects
                and [r[2] for r in con.execute("PRAGMA index_info(station_traffic_cover)")][1:2] == ["visitor"]
                and con.execute("SELECT 1 FROM station_traffic_meta WHERE id=1").fetchone() is not None
            )
        if not ready:
            with db.connect(write=True) as con:
                con.execute("CREATE TABLE IF NOT EXISTS station_traffic_meta(id INTEGER PRIMARY KEY CHECK(id=1),started REAL NOT NULL)")
                con.execute("""CREATE TABLE IF NOT EXISTS station_traffic(
                    at REAL NOT NULL,day TEXT NOT NULL,station_id TEXT NOT NULL,station_name TEXT NOT NULL,domain TEXT NOT NULL,
                    placement TEXT NOT NULL,page TEXT NOT NULL,kind TEXT NOT NULL,visitor TEXT NOT NULL,view_id TEXT NOT NULL,
                    traffic TEXT NOT NULL,reason TEXT NOT NULL,
                    PRIMARY KEY(visitor,view_id,station_id,placement,page,kind))""")
                con.execute("CREATE INDEX IF NOT EXISTS station_traffic_rate ON station_traffic(visitor,at)")
                con.execute("INSERT OR IGNORE INTO station_traffic_meta VALUES(1,?)", (now(),))
                if not con.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='station_traffic_stations'").fetchone():
                    con.execute("""CREATE TABLE station_traffic_stations(
                        station_id TEXT PRIMARY KEY,station_name TEXT NOT NULL,domain TEXT NOT NULL,
                        last_at REAL NOT NULL,events INTEGER NOT NULL
                    ) WITHOUT ROWID""")
                    con.execute("""INSERT INTO station_traffic_stations
                        SELECT station_id,station_name,domain,MAX(at),COUNT(*)
                        FROM station_traffic GROUP BY station_id""")
                if not con.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='station_traffic_daily'").fetchone():
                    con.execute("""CREATE TABLE station_traffic_daily(
                        day TEXT NOT NULL,traffic TEXT NOT NULL,station_id TEXT NOT NULL,
                        page TEXT NOT NULL,placement TEXT NOT NULL,
                        impressions INTEGER NOT NULL,outbound INTEGER NOT NULL,profile INTEGER NOT NULL,
                        report INTEGER NOT NULL,details INTEGER NOT NULL,
                        PRIMARY KEY(day,traffic,station_id,page,placement)
                    ) WITHOUT ROWID""")
                    con.execute("""INSERT INTO station_traffic_daily
                        SELECT day,traffic,station_id,page,placement,
                               SUM(kind='impression'),SUM(kind='outbound'),SUM(kind='profile'),
                               SUM(kind='report'),SUM(kind='details')
                        FROM station_traffic GROUP BY day,traffic,station_id,page,placement""")
                # Rebuild the previous day-first index only when its key order differs.
                columns = [row[2] for row in con.execute("PRAGMA index_info(station_traffic_cover)")]
                if columns and columns[1:2] != ["visitor"]:
                    con.execute("DROP INDEX station_traffic_cover")
                con.execute("""CREATE INDEX IF NOT EXISTS station_traffic_cover
                    ON station_traffic(day,visitor,traffic,station_id,page,placement,kind)
                    WHERE kind IN ('impression','outbound')""")
                con.execute("DROP INDEX IF EXISTS station_traffic_report")
                con.execute("""CREATE TRIGGER IF NOT EXISTS station_traffic_rollup_insert AFTER INSERT ON station_traffic BEGIN
                    INSERT INTO station_traffic_stations VALUES(NEW.station_id,NEW.station_name,NEW.domain,NEW.at,1)
                    ON CONFLICT(station_id) DO UPDATE SET
                        station_name=CASE WHEN excluded.last_at>=station_traffic_stations.last_at THEN excluded.station_name ELSE station_traffic_stations.station_name END,
                        domain=CASE WHEN excluded.last_at>=station_traffic_stations.last_at THEN excluded.domain ELSE station_traffic_stations.domain END,
                        last_at=MAX(station_traffic_stations.last_at,excluded.last_at),
                        events=station_traffic_stations.events+1;
                    INSERT INTO station_traffic_daily VALUES(
                        NEW.day,NEW.traffic,NEW.station_id,NEW.page,NEW.placement,
                        CASE WHEN NEW.kind='impression' THEN 1 ELSE 0 END,
                        CASE WHEN NEW.kind='outbound' THEN 1 ELSE 0 END,
                        CASE WHEN NEW.kind='profile' THEN 1 ELSE 0 END,
                        CASE WHEN NEW.kind='report' THEN 1 ELSE 0 END,
                        CASE WHEN NEW.kind='details' THEN 1 ELSE 0 END
                    ) ON CONFLICT(day,traffic,station_id,page,placement) DO UPDATE SET
                        impressions=station_traffic_daily.impressions+excluded.impressions,
                        outbound=station_traffic_daily.outbound+excluded.outbound,
                        profile=station_traffic_daily.profile+excluded.profile,
                        report=station_traffic_daily.report+excluded.report,
                        details=station_traffic_daily.details+excluded.details;
                END""")
        db._station_traffic_ready = True


def _cache_for(db):
    cache = getattr(db, "_station_traffic_cache", None)
    if cache is None:
        with _SCHEMA_LOCK:
            cache = getattr(db, "_station_traffic_cache", None)
            if cache is None:
                cache = ReportCache()
                db._station_traffic_cache = cache
    return cache


_VISITOR_SQL = """SELECT visitor,day,traffic,station_id,page,placement,kind
    FROM station_traffic INDEXED BY station_traffic_cover
    WHERE kind IN ('impression','outbound') AND day=? {filters}
    ORDER BY visitor"""


def _compute_report(con, start, end, started, filters, params, traffic):
    all_traffic = traffic == "all"
    start_iso, end_iso = start.isoformat(), end.isoformat()

    def zero_counts():
        return [0, 0, 0, 0, 0]

    def add_counts(target, imp, out, prof, rep, det):
        target[0] += imp; target[1] += out; target[2] += prof; target[3] += rep; target[4] += det

    raw_c = zero_counts()
    sel_c = zero_counts()
    cls_c = defaultdict(zero_counts)
    day_c = defaultdict(zero_counts)
    st_c = defaultdict(zero_counts)
    pg_c = defaultdict(zero_counts)
    pl_c = defaultdict(zero_counts)
    det_c = defaultdict(zero_counts)

    raw_uv, cls_uv, day_uv = Visitors(), Visitors(), Visitors()
    st_uv, pg_uv, pl_uv, det_uv = Visitors(), Visitors(), Visitors(), Visitors()
    days_with_events = set()
    con.row_factory = None
    for d, tr, sid, pg, pl, imp, out, prof, rep, det in con.execute(
        "SELECT day,traffic,station_id,page,placement,impressions,outbound,profile,report,details "
        "FROM station_traffic_daily WHERE day BETWEEN ? AND ?" + filters, (start_iso, end_iso, *params)
    ):
        if imp or out:
            days_with_events.add(d)
        add_counts(raw_c, imp, out, prof, rep, det)
        add_counts(cls_c[tr], imp, out, prof, rep, det)
        if all_traffic or tr == traffic:
            add_counts(sel_c, imp, out, prof, rep, det)
            add_counts(day_c[d], imp, out, prof, rep, det)
            add_counts(st_c[sid], imp, out, prof, rep, det)
            add_counts(pg_c[pg], imp, out, prof, rep, det)
            add_counts(pl_c[pl], imp, out, prof, rep, det)
            add_counts(det_c[(sid, pg, pl)], imp, out, prof, rep, det)

    sql = _VISITOR_SQL.format(filters=filters)
    for vis, d, tr, sid, pg, pl, kind in visitor_rows(con, days_with_events, sql, params):
        raw_uv.add(kind, vis)
        cls_uv.add((tr, kind), vis)
        if all_traffic or tr == traffic:
            day_uv.add((d, kind), vis)
            st_uv.add((sid, kind), vis)
            pg_uv.add((pg, kind), vis)
            pl_uv.add((pl, kind), vis)
            det_uv.add(((sid, pg, pl), kind), vis)

    def pack(c, uv_pair):
        return measures(c[0], c[1], c[2], c[3], c[4], uv_pair[0], uv_pair[1])

    def uv_len(mapping, key):
        return mapping[key, "impression"], mapping[key, "outbound"]

    raw_pair = raw_uv["impression"], raw_uv["outbound"]
    summary = pack(sel_c, raw_pair if all_traffic else uv_len(cls_uv, traffic))
    raw = pack(raw_c, raw_pair)
    classes = {tr: pack(c, uv_len(cls_uv, tr)) for tr, c in cls_c.items()}
    trend = {d: pack(c, uv_len(day_uv, d)) for d, c in day_c.items()}
    groups = {
        "stations": [{"station_id": sid, **pack(c, uv_len(st_uv, sid))} for sid, c in st_c.items()],
        "pages": [{"page": pg, **pack(c, uv_len(pg_uv, pg))} for pg, c in pg_c.items()],
        "placements": [{"placement": pl, **pack(c, uv_len(pl_uv, pl))} for pl, c in pl_c.items()],
        "details": [{"station_id": sid, "page": pg, "placement": pl, **pack(c, uv_len(det_uv, (sid, pg, pl)))}
                    for (sid, pg, pl), c in det_c.items()],
    }
    empty = {key: 0 for key in ("impressions", "outbound", "profile", "report", "details", "visitors", "outbound_visitors", "internal_clicks")} | {"ctr": None}
    days = [{"day": (start + timedelta(days=i)).isoformat(), **trend.get((start + timedelta(days=i)).isoformat(), empty)}
            for i in range((end - start).days + 1)]
    groups["stations"].sort(key=lambda r: (-r["outbound"], -r["impressions"], r["station_id"]))
    return {"start": start_iso, "end": end_iso, "traffic": traffic, "started_at": started,
            "summary": summary, "raw": raw, "classes": classes, "trend": days, **groups}


def report(db, start=None, end=None, station_id="", page="", placement="", traffic="clean"):
    ensure_schema(db)
    today = datetime.now(TZ).date()
    start, end = start or today - timedelta(days=29), end or today
    if end < start or (end - start).days >= 366:
        raise HTTPException(422, "请选择结束不早于开始、最多 366 天的日期范围")
    if (page and page not in PAGES) or (placement and placement not in PLACEMENTS) or len(station_id) > 100:
        raise HTTPException(422, "中转站、页面或展示位置不正确")
    key = (start.isoformat(), end.isoformat(), station_id, page, placement, traffic)
    filters, params = "", []
    for column, value in (("station_id", station_id), ("page", page), ("placement", placement)):
        if value:
            filters += f" AND {column}=?"
            params.append(value)
    with report_connection(db) as con:
        started = con.execute("SELECT started FROM station_traffic_meta WHERE id=1").fetchone()[0]
        events = con.execute("SELECT COALESCE(SUM(impressions+outbound+profile+report+details),0) "
                             "FROM station_traffic_daily WHERE day BETWEEN ? AND ?" + filters,
                             (key[0], key[1], *params)).fetchone()[0]
        history = {sid: {"id": sid, "name": name, "domain": domain, "hidden": True}
                   for sid, name, domain in con.execute(
                       "SELECT station_id,station_name,domain FROM station_traffic_stations ORDER BY last_at")}
        for sid, name, domain, visible in con.execute(
            "SELECT id,json_extract(data,'$.name'),json_extract(data,'$.domain'),json_extract(data,'$.visible') "
            "FROM entities WHERE kind='stations' ORDER BY updated DESC"
        ):
            history[sid] = {"id": sid, "name": name, "domain": domain, "hidden": not visible}
        data = _cache_for(db).get(key, started, lambda: _compute_report(
            con, start, end, started, filters, params, traffic),
            events=events, live=start <= today <= end)
    data["options"] = {"stations": list(history.values()), "pages": PAGES, "placements": PLACEMENTS}
    return data


def register(app, db, session):
    ensure_schema(db)

    @app.post("/api/public/station-traffic/session")
    def tickets(spec: TicketRequest, request: Request, response: Response):
        same_origin(request, spec.page)
        visitor = request.cookies.get(COOKIE, "")
        if not re.fullmatch(r"[a-zA-Z0-9_-]{32,100}", visitor):
            visitor = secrets.token_urlsafe(32)
            response.set_cookie(COOKIE, visitor, httponly=True, secure=request.url.scheme == "https", samesite="lax", max_age=365 * 86400, path="/")
        identity, expires = visitor_hash(db, "station-traffic:" + visitor), now() + 86400
        selected = set(spec.station_ids)
        tokens = {s["id"]: db.cipher.encrypt(json.dumps({"scope": "station-traffic", "station_id": s["id"], "page": spec.page,
                    "visitor": identity, "expires": expires}).encode()).decode()
                  for s in db.list("stations") if s["id"] in selected and s.get("visible") and not s.get("demo")}
        return {"tokens": tokens, "expires": expires}

    @app.post("/api/public/station-traffic/events")
    def collect(spec: Batch, request: Request):
        same_origin(request)
        cookie = request.cookies.get(COOKIE, "")
        if not re.fullmatch(r"[a-zA-Z0-9_-]{32,100}", cookie):
            raise HTTPException(403, "统计凭据已失效")
        identity, current = visitor_hash(db, "station-traffic:" + cookie), now()
        accepted = duplicates = rejected = 0
        with db.connect(write=True) as con:
            if con.execute("SELECT count(*) FROM station_traffic WHERE visitor=? AND at>?", (identity, current - 60)).fetchone()[0] >= 600:
                raise HTTPException(429, "统计请求过于频繁")
            traffic, reason = classify(db, request, any(e.automated for e in spec.events), con)
            for event in spec.events:
                try:
                    ticket = json.loads(db.cipher.decrypt(event.token.encode()).decode())
                except (InvalidToken, ValueError, UnicodeError):
                    rejected += 1; continue
                if (not isinstance(ticket, dict) or ticket.get("scope") != "station-traffic" or ticket.get("visitor") != identity
                        or type(ticket.get("expires")) not in (int, float) or not math.isfinite(ticket["expires"]) or ticket["expires"] < current
                        or ticket.get("page") != event.page or event.placement not in ALLOWED[event.page]):
                    rejected += 1; continue
                station = db.get("stations", ticket.get("station_id", ""), con)
                if not station or not station.get("visible") or station.get("demo"):
                    rejected += 1; continue
                inserted = con.execute("INSERT OR IGNORE INTO station_traffic VALUES(?,?,?,?,?,?,?,?,?,?,?,?)", (
                    current, datetime.fromtimestamp(current, TZ).date().isoformat(), ticket["station_id"], station["name"], station["domain"],
                    event.placement, event.page, event.kind, identity, event.view_id, traffic, reason)).rowcount
                accepted += bool(inserted); duplicates += not inserted
        return {"accepted": accepted, "duplicates": duplicates, "rejected": rejected}

    def data(start: date | None = None, end: date | None = None, station_id: str = "", page: str = "", placement: str = "",
             traffic: Traffic = "clean", user=Depends(session)):
        return report(db, start, end, station_id, page, placement, traffic)
    app.get("/api/admin/station-traffic")(data)

    @app.get("/api/admin/station-traffic/report.csv")
    def export(result=Depends(data)):
        stream = io.StringIO(); writer = csv.writer(stream)
        writer.writerow(["中转站", "域名", "页面", "位置", "曝光", "曝光人数", "官网点击", "官网点击人数", "外跳点击率", "站点档案", "查看报告", "展开详情"])
        stations = {s["id"]: s for s in result["options"]["stations"]}
        def cell(value):
            value = str(value)
            return "'" + value if value.lstrip().startswith(("=", "+", "-", "@")) else value
        for row in result["details"]:
            station = stations.get(row["station_id"], {})
            writer.writerow([cell(station.get("name", row["station_id"])), cell(station.get("domain", "")), PAGES.get(row["page"], row["page"]),
                             PLACEMENTS.get(row["placement"], row["placement"]), row["impressions"], row["visitors"], row["outbound"], row["outbound_visitors"],
                             "" if row["ctr"] is None else str(row["ctr"]) + "%", row["profile"], row["report"], row["details"]])
        return Response("\ufeff" + stream.getvalue(), media_type="text/csv; charset=utf-8", headers={"Content-Disposition": 'attachment; filename="station-traffic.csv"'})
