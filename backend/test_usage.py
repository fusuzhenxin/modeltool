"""Counts interactive test starts in Beijing time."""
from datetime import date, datetime, timedelta
from uuid import UUID
from typing import Literal

from fastapi import Depends, HTTPException, Request
from pydantic import Field

from .ad_analytics import visitor_hash
from .core import TZ, digest, now
from .members import COOKIE
from .models import StrictModel
from .station_traffic import same_origin


KINDS = {
    "trace_api": "模型指纹 · API", "trace_manual": "模型指纹 · 手动",
    "claude": "Claude 环境检测", "relay": "中转站功能检测", "ability": "模型能力测试",
    "logic": "逻辑推理测试", "code": "代码能力测试", "qa": "知识问答测试",
    "candy": "糖果测试", "pelican": "骑车绘图测试",
}

API_KINDS = ("trace_api", "relay", "ability", "logic", "code", "qa", "candy", "pelican")


class Start(StrictModel):
    run: UUID
    browser: UUID
    kind: str = Field(max_length=20)
    source: str = Field(default="", pattern=r"^[a-zA-Z0-9_-]{0,48}$")
    article: str = Field(default="", pattern=r"^[a-zA-Z0-9_-]{0,48}$")


class Outcome(StrictModel):
    run: UUID
    browser: UUID
    outcome: Literal["success", "failed", "cancelled"]


def queues():
    from chat_stream import GENERAL, CYCLING
    return {"general": GENERAL.snapshot(), "cycling": CYCLING.snapshot()}


def beijing_day():
    return datetime.fromtimestamp(now(), TZ).date().isoformat()


def register(app, db, session):
    with db.connect(write=True) as con:
        con.executescript("""
            CREATE TABLE IF NOT EXISTS public_test_meta(
                id INTEGER PRIMARY KEY CHECK(id=1), started TEXT NOT NULL, total INTEGER NOT NULL);
            CREATE TABLE IF NOT EXISTS public_test_days(day TEXT PRIMARY KEY, runs INTEGER NOT NULL);
            CREATE TABLE IF NOT EXISTS public_test_runs(
                run TEXT PRIMARY KEY, day TEXT NOT NULL, person TEXT NOT NULL, kind TEXT NOT NULL,
                source TEXT NOT NULL, article TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS public_test_results(
                run TEXT PRIMARY KEY REFERENCES public_test_runs(run) ON DELETE CASCADE,
                owner TEXT NOT NULL, outcome TEXT);
            CREATE INDEX IF NOT EXISTS public_test_by_person ON public_test_runs(day,person);
            CREATE INDEX IF NOT EXISTS public_test_by_kind ON public_test_runs(day,kind,person);
        """)
        con.execute("INSERT OR IGNORE INTO public_test_meta VALUES (1,?,0)", (beijing_day(),))
        if not con.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='public_test_kind_totals'").fetchone():
            con.execute("CREATE TABLE public_test_kind_totals(kind TEXT PRIMARY KEY, runs INTEGER NOT NULL)")
            con.execute("INSERT INTO public_test_kind_totals SELECT kind,COUNT(*) FROM public_test_runs GROUP BY kind")
        con.execute("""CREATE TRIGGER IF NOT EXISTS count_public_test_kind AFTER INSERT ON public_test_runs BEGIN
            INSERT INTO public_test_kind_totals VALUES(NEW.kind,1)
            ON CONFLICT(kind) DO UPDATE SET runs=runs+1;
        END""")
        # Backfill earlier starts once, then count only newly inserted runs.
        if not con.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='public_fingerprint_days'").fetchone():
            con.execute("CREATE TABLE public_fingerprint_days(day TEXT PRIMARY KEY, runs INTEGER NOT NULL)")
            con.execute("""INSERT INTO public_fingerprint_days SELECT day,COUNT(*) FROM public_test_runs
                WHERE kind IN ('trace_api','trace_manual') GROUP BY day""")
        con.execute("""CREATE TRIGGER IF NOT EXISTS count_public_fingerprints AFTER INSERT ON public_test_runs
            WHEN NEW.kind IN ('trace_api','trace_manual') BEGIN
                INSERT INTO public_fingerprint_days VALUES(NEW.day,1)
                ON CONFLICT(day) DO UPDATE SET runs=runs+1;
            END""")

    @app.post("/api/public/test-usage/start")
    def record(spec: Start, request: Request):
        same_origin(request)
        if spec.kind not in KINDS:
            raise HTTPException(422, "未知测试项目")
        day = beijing_day()
        guest = visitor_hash(db, f"usage:{day}:browser:{spec.browser}")
        owner = visitor_hash(db, f"result:{spec.run}:{spec.browser}")
        with db.connect(write=True) as con:
            person = guest
            token = request.cookies.get(COOKIE)
            if token:
                member = con.execute("""SELECT s.member_id FROM member_sessions s
                    JOIN member_accounts a ON a.id=s.member_id WHERE s.token=? AND s.expires>? AND a.enabled=1""",
                    (digest(token), now())).fetchone()
                if member:
                    person = visitor_hash(db, f"usage:{day}:member:{member[0]}")
                    con.execute("UPDATE public_test_runs SET person=? WHERE day=? AND person=?", (person, day, guest))
            inserted = con.execute("INSERT OR IGNORE INTO public_test_runs VALUES(?,?,?,?,?,?)",
                (str(spec.run), day, person, spec.kind, spec.source, spec.article)).rowcount
            if inserted:
                con.execute("INSERT INTO public_test_results(run,owner) VALUES(?,?)", (str(spec.run), owner))
                con.execute("UPDATE public_test_meta SET total=total+1 WHERE id=1")
                con.execute("""INSERT INTO public_test_days VALUES(?,1)
                    ON CONFLICT(day) DO UPDATE SET runs=runs+1""", (day,))
        return {"ok": True}

    @app.post("/api/public/test-usage/finish")
    def finish(spec: Outcome, request: Request):
        same_origin(request)
        owner = visitor_hash(db, f"result:{spec.run}:{spec.browser}")
        # A paused task can resume with the same run ID. Count it once, even across days.
        with db.connect(write=True) as con:
            con.execute("""UPDATE public_test_results SET outcome=? WHERE run=? AND owner=?
                AND (outcome IS NULL OR (outcome='failed' AND ?!='failed'))""",
                (spec.outcome, str(spec.run), owner, spec.outcome))
        return {"ok": True}

    @app.get("/api/admin/test-usage/queues")
    def live_queues(_=Depends(session)):
        return queues()

    def summary(con, today):
        return dict(con.execute("""SELECT started,total,
            COALESCE((SELECT runs FROM public_test_days WHERE day=?),0) AS today_runs
            FROM public_test_meta WHERE id=1""", (today,)).fetchone())

    @app.get("/api/admin/test-usage/fingerprint")
    def fingerprint(_=Depends(session)):
        with db.connect() as con:
            return dict(con.execute("""SELECT COALESCE(SUM(runs),0) AS total,
                COALESCE(SUM(CASE WHEN day=? THEN runs END),0) AS today_runs
                FROM public_fingerprint_days""", (beijing_day(),)).fetchone())

    @app.get("/api/admin/test-usage")
    def details(day: date | None = None, _=Depends(session)):
        today = beijing_day()
        selected = day.isoformat() if day else today
        with db.connect() as con:
            con.execute("BEGIN")
            result = summary(con, today)
            count = "COUNT(*) AS runs, COUNT(DISTINCT person) AS people"
            result["today_people"] = con.execute(
                "SELECT COUNT(DISTINCT person) FROM public_test_runs WHERE day=?", (today,)).fetchone()[0]
            overall = dict(con.execute(f"SELECT {count} FROM public_test_runs WHERE day=?", (selected,)).fetchone())
            by_kind = {r["kind"]: dict(r) for r in con.execute(f"""
                SELECT kind,{count}, COUNT(outcome) FILTER(WHERE outcome='success') AS success,
                    COUNT(outcome) FILTER(WHERE outcome='failed') AS failed,
                    COUNT(outcome) FILTER(WHERE outcome='cancelled') AS cancelled
                FROM public_test_runs LEFT JOIN public_test_results USING(run)
                WHERE day=? GROUP BY kind""", (selected,))}
            result["outcomes"] = {name: sum(row[name] for row in by_kind.values())
                                  for name in ("success", "failed", "cancelled")}
            totals = dict(con.execute("SELECT kind,runs FROM public_test_kind_totals"))
            result["api_total"] = sum(totals.get(kind, 0) for kind in API_KINDS)
            result["day_api_runs"] = sum(row["runs"] for kind, row in by_kind.items() if kind in API_KINDS)
            first = max(date.fromisoformat(result["started"]), date.fromisoformat(selected) - timedelta(days=6))
            days = {r["day"]: dict(r) for r in con.execute(f"""SELECT day,{count} FROM public_test_runs
                WHERE day BETWEEN ? AND ? GROUP BY day""", (first.isoformat(), selected))}
            trend = []
            for offset in range((date.fromisoformat(selected) - first).days + 1):
                key = (first + timedelta(days=offset)).isoformat()
                trend.append(days.get(key, {"day": key, "runs": 0, "people": 0}))
            sources = [dict(r) for r in con.execute(f"""SELECT source,article,{count} FROM public_test_runs
                WHERE day=? GROUP BY source,article ORDER BY runs DESC,source,article""", (selected,))]
        return {**result, "queues": queues(), "today": today, "day": selected, "overall": overall, "sources": sources, "trend": trend,
                "kinds": [{"kind": k, "label": label, "success": 0, "failed": 0, "cancelled": 0, **by_kind.get(k, {"runs": 0, "people": 0})}
                          for k, label in KINDS.items()]}
