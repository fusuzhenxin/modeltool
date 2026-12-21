"""Paginated individual observations, including children of grouped executions."""
import json
import math
from datetime import datetime, time, timedelta

from .core import TZ
from .stability import outcome


def search(db, *, page=1, page_size=12, station_id="", model="", kind="", status="",
           exclusion="", q="", start=None, end=None):
    clauses, params = [], []
    for field, value in (("j.station_id", station_id), ("j.model", model),
                         ("json_extract(j.config,'$.kind')", kind), ("j.status", status)):
        if value:
            clauses.append(field + "=?")
            params.append(value)
    if exclusion:
        clauses.append("COALESCE(json_extract(x.data,'$.active'),0)=" + ("1" if exclusion == "excluded" else "0"))
    if start:
        clauses.append("COALESCE(j.started,j.created)>=?")
        params.append(datetime.combine(start, time.min, TZ).timestamp())
    if end:
        clauses.append("COALESCE(j.started,j.created)<?")
        params.append(datetime.combine(end + timedelta(days=1), time.min, TZ).timestamp())
    if q.strip():
        clauses.append("instr(lower(j.id||' '||j.model||' '||j.error||' '||COALESCE(json_extract(s.data,'$.name'),'')||' '||COALESCE(json_extract(s.data,'$.domain'),'')),?)>0")
        params.append(q.strip().lower())
    source = """FROM jobs j
        LEFT JOIN entities x ON x.kind='job_exclusions' AND x.id=j.id
        LEFT JOIN entities s ON s.kind='stations' AND s.id=j.station_id"""
    where = " WHERE " + " AND ".join(clauses) if clauses else ""
    with db.connect() as con:
        total = con.execute("SELECT count(*) " + source + where, params).fetchone()[0]
        pages = max(1, math.ceil(total / page_size))
        page = min(page, pages)
        rows = con.execute("""SELECT j.id,j.station_id,j.model,j.status,j.created,j.started,j.ended,
            j.error,j.cancel,j.report_id,j.config,x.data AS exclusion,
            CASE WHEN json_extract(x.data,'$.active')=1
                 THEN json_extract(x.data,'$.reason') END AS exclusion_reason
            """ + source + where + " ORDER BY COALESCE(j.started,j.created) DESC,j.id DESC LIMIT ? OFFSET ?",
            [*params, page_size, (page - 1) * page_size])
        items = []
        for raw in rows:
            row = dict(raw)
            config = json.loads(row.pop("config"))
            row.update(kind=config.get("kind"), execution_id=config.get("execution_id"),
                       stat_outcome=outcome(raw), scores=[])
            row["exclusion"] = json.loads(row["exclusion"]) if row["exclusion"] else None
            row.pop("exclusion_reason")
            if row["status"] == "done" and row["report_id"]:
                scores = con.execute("""SELECT json_extract(data,'$.result.score'),
                    json_extract(data,'$.result.ability.score'),json_extract(data,'$.result.artwork.score')
                    FROM report_summaries WHERE id=?""", (row["report_id"],)).fetchone()
                if scores:
                    row["scores"] = [{"label": label, "value": value} for label, value in zip(
                        ("接口功能", "糖果" if row["kind"] == "site_candy" else "能力", "作品结构"), scores)
                        if isinstance(value, (int, float)) and not isinstance(value, bool)]
            items.append(row)
        models = [r[0] for r in con.execute("SELECT DISTINCT model FROM jobs ORDER BY model")]
        kinds = [r[0] for r in con.execute("SELECT DISTINCT json_extract(config,'$.kind') FROM jobs ORDER BY 1") if r[0]]
    return {"items": items, "total": total, "page": page, "pages": pages, "page_size": page_size,
            "models": models, "kinds": kinds}
