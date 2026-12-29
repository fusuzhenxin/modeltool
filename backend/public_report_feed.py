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
PUBLIC_ARTWORK = PUBLISHED + " AND json_extract(data,'$.result.artwork.available')=1"
FIELDS = ("model", "time", "kind", "score", "identity", "level", "protocol_tested", "title")
PROTOCOL_WEIGHT = {"unknown": 0, "ok": 1, "warn": 2, "bad": 3}
IDENTITY_WEIGHT = {"untested": 0, "consistent": 1, "related": 2, "inconclusive": 3, "mismatch": 4}


def visible_stations(db):
    return {s["id"]: {k: s.get(k, "") for k in ("id", "name", "domain", "description", "logo", "models", "website_url")}
            | {"order": s.get("order", 0)} for s in db.list("stations") if s["visible"]}


def selection(stations, station=""):
    ids = [s["id"] for s in stations.values() if not station or s["domain"] == station]
    return f"{PUBLISHED} AND {STATION_ID} IN ({','.join('?' for _ in ids)})", ids


def report_rows(con, stations, date=None, station="", limit=None, offset=0, fields=FIELDS):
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
        data["result"] = {k: result[k] for k in fields if k in result}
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


def artwork_page(db, stations, query):
    from datetime import date
    size = 8
    filters = {}
    if not stations:
        return {"reports": [], "stations": [], "filters": filters, "demo": False,
                "total": 0, "page": 1, "pages": 1, "page_size": size}
    where = PUBLIC_ARTWORK + " AND " + STATION_ID + " IN (" + ",".join("?" for _ in stations) + ")"
    args = list(stations)
    requested = query.get("page", "")
    page = max(1, int(requested)) if requested.isascii() and requested.isdigit() and len(requested) < 16 else 1
    day = query.get("date", "")
    try:
        if day and date.fromisoformat(day).isoformat() == day:
            filters["date"] = day
            where += f" AND {REPORT_TIME} >= ? AND {REPORT_TIME} < ?"
            args.extend([day, day + "\uffff"])
    except ValueError:
        pass
    mode = query.get("mode", "")
    if mode in ("svg", "html2d", "three"):
        filters["mode"] = mode
        where += " AND json_extract(data,'$.result.artwork.mode')=?"
        args.append(mode)
    search = query.get("q", "").strip()[:120]
    with db.connect() as con:
        if search:
            filters["q"] = search
            needle = search.casefold()
            labels = {sid: (s["name"] + " " + s["domain"] + " ").casefold() for sid, s in stations.items()}
            con.create_function("matches_artwork", 2, lambda sid, model:
                                needle in labels.get(sid, "") + str(model or "").casefold())
            where += f" AND matches_artwork({STATION_ID},model)"
        con.execute("BEGIN")
        # Without statistics SQLite prefers the broad status index and sorts all matches.
        source = f"FROM report_summaries INDEXED BY report_summaries_public_art WHERE {where}"
        total, demo = con.execute(f"SELECT count(*), max(json_extract(data,'$.demo')) {source}", args).fetchone()
        pages = max(1, math.ceil(total / size))
        page = min(page, pages)
        rows = con.execute(f"""SELECT id,data {source}
            ORDER BY {REPORT_TIME} DESC, updated DESC, id DESC LIMIT ? OFFSET ?""",
            [*args, size, (page - 1) * size])
        reports, sites = [], {}
        for row in rows:
            record = json.loads(row["data"])
            site = stations[record["station_id"]]
            sites[site["id"]] = {k: site[k] for k in ("domain", "website_url")}
            result = record["result"]
            art = result["artwork"]
            reports.append({"id": row["id"], "stationId": site["id"], "stationName": site["name"],
                            "domain": site["domain"], "demo": bool(record.get("demo")),
                            "model": result.get("model"), "time": result.get("time"), "kind": result.get("kind"),
                            "artwork": {k: art[k] for k in ("available", "mode", "mode_name", "score") if k in art}})
    return {"reports": reports, "stations": list(sites.values()), "filters": filters, "demo": bool(demo),
            "total": total, "page": page, "pages": pages, "page_size": size}


def station_directory(db, date, search, category, page):
    stations = visible_stations(db)
    needle = search.strip().casefold()
    page_size = 6

    def matches(group):
        if needle and needle not in (group["name"] + " " + group["domain"]).casefold():
            return False
        if category == "degraded":
            return group.get("degraded", False)
        if category == "compatibility":
            return group["level"] in ("warn", "bad")
        if category in ("consistent", "mismatch"):
            return group.get("identity_status") == category
        return category not in ("ok", "warn", "bad") or category == group["level"]

    with db.connect() as con:
        con.execute("BEGIN")
        # Classification uses the same rules as the daily feed, never historical payloads.
        groups = summarize(report_rows(con, stations, date))
        active = len(groups)
        total = sum(g["reportCount"] for g in groups)
        demo = any(g["demo"] for g in groups)
        seen = {g["stationId"] for g in groups}
        groups.extend({"name": s["name"], "domain": s["domain"], "stationId": sid,
                       "reports": [], "level": "unknown", "abilityCount": 0}
                      for sid, s in stations.items() if sid not in seen)
        filtered = [g for g in groups if matches(g)]
        filtered.sort(key=lambda g: g["domain"])
        filtered.sort(key=lambda g: g["reports"][0]["time"] if g["reports"] else "", reverse=True)
        filtered.sort(key=lambda g: stations[g["stationId"]]["order"])
        pages = max(1, math.ceil(len(filtered) / page_size))
        page = min(page, pages)
        visible = filtered[(page - 1) * page_size:page * page_size]
        ids = [g["stationId"] for g in visible]
        if ids:
            where, args = selection({sid: stations[sid] for sid in ids})
            totals = dict(con.execute(f"""SELECT {STATION_ID}, COUNT(*) FROM report_summaries
                WHERE {where} GROUP BY {STATION_ID}""", args))
            for group in visible:
                group["historyCount"] = totals.get(group["stationId"], 0)
    return {"date": date, "groups": visible, "stations": [stations[sid] for sid in ids],
            "registered": len(stations), "active": active, "report_count": total, "demo": demo,
            "total": len(filtered), "page": page, "pages": pages, "page_size": page_size}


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
