"""Small public feeds for the homepage and the daily report table."""
import json
import math
from collections import Counter

from .core import public_report
from .report_quality import normalize_report

PAGE_SIZE = 15
REPORT_TIME = "json_extract(data,'$.result.time')"
REPORT_DAY = f"substr({REPORT_TIME},1,10)"
STATION_ID = "json_extract(data,'$.station_id')"
PUBLISHED = "json_extract(data,'$.status')='published' AND COALESCE(json_extract(data,'$.excluded_reason'),'')!='billing'"
FIELDS = ("model", "time", "kind", "score", "identity", "level", "protocol_tested", "title")
PROTOCOL_WEIGHT = {"unknown": 0, "ok": 1, "warn": 2, "bad": 3}
IDENTITY_WEIGHT = {"untested": 0, "consistent": 1, "related": 2, "inconclusive": 3, "mismatch": 4}


def visible_stations(db):
    return {s["id"]: {k: s.get(k, "") for k in ("id", "name", "domain", "description", "logo", "models", "website_url")}
            | {"order": s.get("order", 0)} for s in db.list("stations") if s["visible"]}


def selection(stations, station=""):
    ids = [s["id"] for s in stations.values() if not station or s["domain"] == station]
    return f"{PUBLISHED} AND {STATION_ID} IN ({','.join('?' for _ in ids)})", ids


def report_rows(con, stations, date=None, station="", limit=None, offset=0):
    where, args = selection(stations, station)
    if date:
        where += f" AND {REPORT_TIME} >= ? AND {REPORT_TIME} < ?"
        args += [date, date + "\uffff"]
    query = f"""SELECT id,data,trace_summary FROM report_summaries WHERE {where}
        ORDER BY {REPORT_TIME} DESC, updated DESC, id DESC"""
    if limit is not None:
        query += " LIMIT ? OFFSET ?"
        args += [limit, offset]
    for row in con.execute(query, args):
        data = json.loads(row["data"])
        trace = json.loads(row["trace_summary"]) if row["trace_summary"] else None
        result = normalize_report(data["result"], trace)
        data["result"] = {k: result[k] for k in FIELDS if k in result}
        ability = result.get("ability") or {}
        if ability:
            data["result"]["ability"] = {k: ability[k] for k in ("score", "level") if k in ability}
        yield public_report(dict(data, id=row["id"]), stations[data["station_id"]])


def report_counts(con, stations, station=""):
    where, args = selection(stations, station)
    return con.execute(f"""SELECT {STATION_ID} AS station_id, {REPORT_DAY} AS day, COUNT(*) AS total
        FROM report_summaries WHERE {where} GROUP BY station_id,day""", args).fetchall()


def summarize(rows):
    groups = {}
    for row in rows:
        domain = row["domain"]
        group = groups.setdefault(domain, {
            "domain": domain, "name": row["stationName"], "stationId": row["stationId"], "reports": [],
            "level": "unknown", "identity_status": "untested", "degraded": False,
            "abilityCount": 0, "reportCount": 0, "models": set(), "demo": False,
            "allDemo": True, "hasUnknownProtocol": False,
        })
        if len(group["reports"]) < 3:
            group["reports"].append(row)
        group["reportCount"] += 1
        group["models"].add(row.get("model"))
        group["demo"] |= row["demo"]
        group["allDemo"] &= row["demo"]
        ability = row.get("ability") or {}
        group["abilityCount"] += type(ability.get("score")) in (int, float)
        group["degraded"] |= ability.get("level") == "degraded"
        if row.get("protocol_tested"):
            level = row.get("level")
            group["hasUnknownProtocol"] |= level != "ok"
            if PROTOCOL_WEIGHT.get(level, 0) > PROTOCOL_WEIGHT[group["level"]]:
                group["level"] = level
        status = row["identity"]["status"]
        if IDENTITY_WEIGHT.get(status, 0) > IDENTITY_WEIGHT[group["identity_status"]]:
            group["identity_status"] = status
    for group in groups.values():
        if group.pop("hasUnknownProtocol") and group["level"] == "ok":
            group["level"] = "unknown"
        group["modelCount"] = len(group.pop("models"))
    return sorted(groups.values(), key=lambda g: (-PROTOCOL_WEIGHT[g["level"]], g["domain"]))


def home_overview(db, date):
    stations = visible_stations(db)
    with db.connect() as con:
        rows = list(report_rows(con, stations, date))
    groups = summarize(rows)
    latest = sorted(groups, key=lambda g: g["domain"])
    latest.sort(key=lambda g: g["reports"][0]["time"], reverse=True)
    latest.sort(key=lambda g: stations[g["stationId"]]["order"])
    return {
        "date": date, "station_count": len(groups), "report_count": len(rows),
        "counts": {
            "degraded": sum(g["degraded"] for g in groups),
            "mismatch": sum(g["identity_status"] == "mismatch" for g in groups),
            "compatibility": sum(g["level"] in ("warn", "bad") for g in groups),
            "consistent": sum(g["identity_status"] == "consistent" for g in groups),
        },
        "latest": [g["reports"][0] for g in latest[:3]], "demo": any(g["demo"] for g in groups),
    }


def daily_reports(db, date, station, page):
    stations = visible_stations(db)
    with db.connect() as con:
        con.execute("BEGIN")
        counts = report_counts(con, stations, station)
        days, station_totals = Counter(), Counter()
        for row in counts:
            if row["day"]:
                days[row["day"]] += row["total"]
            station_totals[row["station_id"]] += row["total"]
        rows = list(report_rows(con, stations, date, station))
    groups = summarize(rows)
    for group in groups:
        group["historyCount"] = station_totals[group["stationId"]]
    pages = max(1, math.ceil(len(rows) / PAGE_SIZE))
    page = min(page, pages)
    start = (page - 1) * PAGE_SIZE
    return {
        "date": date, "days": dict(sorted(days.items(), reverse=True)), "groups": groups,
        "stations": [s for s in stations.values() if s["domain"] == station or (not station and s["id"] in station_totals)],
        "reports": rows[start:start + PAGE_SIZE],
        "total": len(rows), "page": page, "pages": pages, "page_size": PAGE_SIZE,
        "history_total": station_totals.total(), "demo": any(g["demo"] for g in groups),
    }
