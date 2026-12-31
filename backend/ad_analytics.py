"""First-party ad events, deduplication and private reporting by page and slot."""
from __future__ import annotations

from collections import defaultdict
import hashlib
import hmac
import json
import re
import secrets
import threading
from datetime import date, datetime, timedelta
from typing import Literal
from urllib.parse import urlsplit

from cryptography.fernet import InvalidToken
from fastapi import Depends, HTTPException, Request, Response
from pydantic import Field

from . import advertising
from .core import TZ, digest, now
from .models import StrictModel
from .traffic_reports import ReportCache, Visitors, report_connection, visitor_rows

COOKIE = "modeltool_ad_visitor"
PAGES = dict(zip(
    ["index", "detect", "trace", "basic", "candy", "pelican", "prompts", "works", "work", "relay", "relays", "stations", "result", "run", "records", "compare", "guide", "setup", "login", "cooperate", "status", "tasks", "examples", "proposals"],
    ["首页", "模型检测页", "模型指纹检测", "基础测试页", "糖果测试页", "鹈鹕骑车测试", "提示词库", "HTML 作品列表", "HTML 作品详情", "中转站检测", "中转日报", "中转站列表", "检测结果", "执行检测", "检测记录", "模型对比", "使用指南", "接口设置", "登录页", "商务合作", "官方模型状态", "检测任务", "检测案例", "收录提案"]
))
PAGE_LABELS = {"/" + name + ".html": label for name, label in PAGES.items()}
PAGE_LABELS.update({'/points.html':'积分兑奖','/claude.html':'Claude 环境检测','/lottery.html':'积分抽奖'})
AI = re.compile(r"gptbot|chatgpt-user|oai-searchbot|claudebot|claude-user|claude-searchbot|anthropic|perplexitybot|perplexity-user|bytespider|cohere-ai|google-extended|amazonbot", re.I)
BOT = re.compile(r"bot\b|crawler|spider|slurp|bingpreview|headless|phantomjs|selenium|playwright|puppeteer|python|curl|wget|httpx|scrapy", re.I)


def page_path(path):
    return "/index.html" if path in ("/", "/index.html") else path


def visitor_hash(db, token):
    # Reuse the installation secret without storing the visitor cookie or a raw IP.
    secret = (db.directory / "encryption.key").read_bytes()
    return hmac.new(secret, token.encode(), hashlib.sha256).hexdigest()


def validate_ticket(db, con, request, encrypted, page):
    cookie=request.cookies.get(COOKIE,'')
    if not re.fullmatch(r'[a-zA-Z0-9_-]{32,100}',cookie):
        raise HTTPException(403,'广告凭据已失效，请刷新页面')
    visitor=visitor_hash(db,cookie)
    try:
        ticket=json.loads(db.cipher.decrypt(encrypted.encode()).decode())
    except (InvalidToken,ValueError,UnicodeError):
        raise HTTPException(403,'广告凭据已失效，请刷新页面') from None
    if not isinstance(ticket,dict) or ticket.get('visitor')!=visitor or not isinstance(ticket.get('expires'),(int,float)) or ticket['expires']<now() or ticket.get('page')!=page or page not in PAGE_LABELS:
        raise HTTPException(403,'广告凭据与页面不符，请刷新页面')
    ad=db.get('ads',ticket.get('ad_id',''),con)
    if not ad or not ad.get('enabled') or ad.get('booking_status','published')!='published' or ticket.get('placement') not in advertising.targets(ad):
        raise HTTPException(409,'赞助内容已失效，请选择其他赞助商')
    start,end=advertising.bounds(ad)
    if not start<=now()<end:
        raise HTTPException(409,'赞助内容已失效，请选择其他赞助商')
    return ticket,ad | {'id':ticket['ad_id']}


def record_click(db,con,request,ticket,view_id,automated):
    current=now()
    if con.execute('SELECT COUNT(*) FROM ad_traffic WHERE visitor=? AND at>?',(ticket['visitor'],current-60)).fetchone()[0]>=300:
        raise HTTPException(429,'统计请求过于频繁')
    traffic,reason=classify(db,request,automated,con)
    ad=db.get('ads',ticket['ad_id'],con)
    con.execute('INSERT OR IGNORE INTO ad_traffic VALUES(?,?,?,?,?,?,?,?,?,?,?)',
        (current,datetime.fromtimestamp(current,TZ).date().isoformat(),ticket['ad_id'],ad['title'],ticket['placement'],ticket['page'],'click',ticket['visitor'],view_id,traffic,reason))
    return traffic


def public_ads(db, request, response, records):
    ref = urlsplit(request.headers.get("referer", ""))
    page = page_path(ref.path)
    if not records or ref.netloc != request.url.netloc or ref.scheme != request.url.scheme or page not in PAGE_LABELS:
        return records
    visitor = request.cookies.get(COOKIE, "")
    if not re.fullmatch(r"[a-zA-Z0-9_-]{32,100}", visitor):
        visitor = secrets.token_urlsafe(32)
        response.set_cookie(COOKIE, visitor, httponly=True, secure=request.url.scheme == "https",
                            samesite="lax", max_age=365 * 86400, path="/")
    identity = visitor_hash(db, visitor)
    return [record | {"tracking_token": db.cipher.encrypt(json.dumps({
        "ad_id": record["id"], "placement": record["placement"], "page": page,
        "visitor": identity, "expires": now() + 86400,
    }).encode()).decode()} for record in records]


class Event(StrictModel):
    token: str = Field(min_length=20, max_length=2000)
    view_id: str = Field(pattern=r"^[a-zA-Z0-9_-]{16,80}$")
    kind: Literal["impression", "click"]
    page: str = Field(max_length=80)
    automated: bool = False


class Batch(StrictModel):
    events: list[Event] = Field(min_length=1, max_length=20)


def classify(db, request, automated, con):
    session = request.cookies.get("modeltool_session", "")
    if session and con.execute("SELECT 1 FROM sessions WHERE token=? AND expires>?", (digest(session), now())).fetchone():
        return "internal", "管理员访问"
    ua = request.headers.get("user-agent", "")
    if AI.search(ua):
        return "automated", "已识别 AI 客户端"
    if automated or BOT.search(ua):
        return "automated", "已识别爬虫或自动化"
    if not re.search(r"Mozilla/|Chrome/|Firefox/|Safari/|Edg/", ua):
        return "unknown", "未识别浏览器"
    return "clean", "未识别自动化"


def metrics(impressions=0, clicks=0, visitors=0):
    impressions, clicks, visitors = impressions or 0, clicks or 0, visitors or 0
    return {"impressions": impressions, "clicks": clicks, "visitors": visitors,
            "ctr": round(clicks / impressions * 100, 2) if impressions else 0}


_SCHEMA_LOCK = threading.Lock()


def ensure_schema(db):
    if getattr(db, "_ad_analytics_ready", False):
        return
    with _SCHEMA_LOCK:
        if getattr(db, "_ad_analytics_ready", False):
            return
        with db.connect() as con:
            objects = {(row[0], row[1]) for row in con.execute(
                "SELECT type,name FROM sqlite_master WHERE name IN "
                "('ad_traffic_meta','ad_traffic','ad_traffic_ads','ad_traffic_daily',"
                "'ad_traffic_cover','ad_traffic_report','ad_traffic_rate','ad_traffic_ad','ad_traffic_rollup_insert')")}
            ready = (
                {("table", "ad_traffic_meta"), ("table", "ad_traffic"), ("table", "ad_traffic_ads"),
                 ("table", "ad_traffic_daily"), ("index", "ad_traffic_cover"), ("index", "ad_traffic_rate"),
                 ("index", "ad_traffic_ad"), ("trigger", "ad_traffic_rollup_insert")} <= objects
                and ("index", "ad_traffic_report") not in objects
                and [r[2] for r in con.execute("PRAGMA index_info(ad_traffic_cover)")][1:2] == ["visitor"]
                and con.execute("SELECT 1 FROM ad_traffic_meta WHERE id=1").fetchone() is not None
            )
        if not ready:
            # Individual execute() calls keep DDL, backfill and trigger installation atomic.
            with db.connect(write=True) as con:
                con.execute("CREATE TABLE IF NOT EXISTS ad_traffic_meta (id INTEGER PRIMARY KEY CHECK(id=1), started REAL NOT NULL)")
                con.execute("""CREATE TABLE IF NOT EXISTS ad_traffic (
                    at REAL NOT NULL, day TEXT NOT NULL, ad_id TEXT NOT NULL, ad_title TEXT NOT NULL,
                    placement TEXT NOT NULL, page TEXT NOT NULL, kind TEXT NOT NULL,
                    visitor TEXT NOT NULL, view_id TEXT NOT NULL, traffic TEXT NOT NULL, reason TEXT NOT NULL,
                    PRIMARY KEY(view_id,ad_id,placement,page,kind)
                )""")
                con.execute("CREATE INDEX IF NOT EXISTS ad_traffic_rate ON ad_traffic(visitor,at)")
                con.execute("INSERT OR IGNORE INTO ad_traffic_meta VALUES(1,?)", (now(),))
                if not con.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='ad_traffic_ads'").fetchone():
                    con.execute("""CREATE TABLE ad_traffic_ads (
                        ad_id TEXT PRIMARY KEY, ad_title TEXT NOT NULL, last_at REAL NOT NULL,
                        impressions INTEGER NOT NULL, clicks INTEGER NOT NULL
                    ) WITHOUT ROWID""")
                    con.execute("""INSERT INTO ad_traffic_ads
                        SELECT ad_id, ad_title, MAX(at),
                               SUM(kind='impression'), SUM(kind='click')
                        FROM ad_traffic GROUP BY ad_id""")
                if not con.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='ad_traffic_daily'").fetchone():
                    con.execute("""CREATE TABLE ad_traffic_daily (
                        day TEXT NOT NULL, traffic TEXT NOT NULL, ad_id TEXT NOT NULL,
                        placement TEXT NOT NULL, page TEXT NOT NULL,
                        impressions INTEGER NOT NULL, clicks INTEGER NOT NULL,
                        PRIMARY KEY(day, traffic, ad_id, placement, page)
                    ) WITHOUT ROWID""")
                    con.execute("""INSERT INTO ad_traffic_daily
                        SELECT day, traffic, ad_id, placement, page,
                               SUM(kind='impression'), SUM(kind='click')
                        FROM ad_traffic GROUP BY day, traffic, ad_id, placement, page""")
                # Rebuild the previous day-first index only when its key order differs.
                columns = [row[2] for row in con.execute("PRAGMA index_info(ad_traffic_cover)")]
                if columns and columns[1:2] != ["visitor"]:
                    con.execute("DROP INDEX ad_traffic_cover")
                con.execute("CREATE INDEX IF NOT EXISTS ad_traffic_ad ON ad_traffic(ad_id,day)")
                con.execute("CREATE INDEX IF NOT EXISTS ad_traffic_cover ON ad_traffic(day,visitor,traffic,ad_id,placement,page)")
                con.execute("DROP INDEX IF EXISTS ad_traffic_report")
                con.execute("""CREATE TRIGGER IF NOT EXISTS ad_traffic_rollup_insert AFTER INSERT ON ad_traffic BEGIN
                    INSERT INTO ad_traffic_ads VALUES(
                        NEW.ad_id, NEW.ad_title, NEW.at,
                        CASE WHEN NEW.kind='impression' THEN 1 ELSE 0 END,
                        CASE WHEN NEW.kind='click' THEN 1 ELSE 0 END
                    ) ON CONFLICT(ad_id) DO UPDATE SET
                        ad_title=CASE WHEN excluded.last_at>=ad_traffic_ads.last_at THEN excluded.ad_title ELSE ad_traffic_ads.ad_title END,
                        last_at=MAX(ad_traffic_ads.last_at, excluded.last_at),
                        impressions=ad_traffic_ads.impressions+excluded.impressions,
                        clicks=ad_traffic_ads.clicks+excluded.clicks;
                    INSERT INTO ad_traffic_daily VALUES(
                        NEW.day, NEW.traffic, NEW.ad_id, NEW.placement, NEW.page,
                        CASE WHEN NEW.kind='impression' THEN 1 ELSE 0 END,
                        CASE WHEN NEW.kind='click' THEN 1 ELSE 0 END
                    ) ON CONFLICT(day, traffic, ad_id, placement, page) DO UPDATE SET
                        impressions=ad_traffic_daily.impressions+excluded.impressions,
                        clicks=ad_traffic_daily.clicks+excluded.clicks;
                END""")
        db._ad_analytics_ready = True


def _cache_for(db):
    cache = getattr(db, "_ad_analytics_cache", None)
    if cache is None:
        with _SCHEMA_LOCK:
            cache = getattr(db, "_ad_analytics_cache", None)
            if cache is None:
                cache = ReportCache()
                db._ad_analytics_cache = cache
    return cache


_VISITOR_SQL = """SELECT visitor,day,traffic,ad_id,placement,page
    FROM ad_traffic INDEXED BY ad_traffic_cover WHERE day=? {filters}
    ORDER BY visitor"""


def _compute_report(con, start, end, started, filters, params, traffic, sponsor_id):
    all_traffic = traffic == "all"
    start_iso, end_iso = start.isoformat(), end.isoformat()
    raw_imp = raw_clk = sel_imp = sel_clk = sel_task = sel_ord = 0
    cls_counts = defaultdict(lambda: [0, 0])
    day_counts = defaultdict(lambda: [0, 0])
    page_counts = defaultdict(lambda: [0, 0])
    slot_counts = defaultdict(lambda: [0, 0])
    ad_counts = defaultdict(lambda: [0, 0, 0, 0])
    det_counts = defaultdict(lambda: [0, 0, 0, 0])
    raw_uv, cls_uv, day_uv = Visitors(), Visitors(), Visitors()
    page_uv, slot_uv, ad_uv, det_uv = Visitors(), Visitors(), Visitors(), Visitors()
    days_with_events = set()
    con.row_factory = None
    for d, tr, aid, pl, pg, imp, clk in con.execute(
        "SELECT day,traffic,ad_id,placement,page,impressions,clicks FROM ad_traffic_daily "
        "WHERE day BETWEEN ? AND ?" + filters, (start_iso, end_iso, *params)
    ):
        days_with_events.add(d)
        raw_imp += imp
        raw_clk += clk
        cc = cls_counts[tr]
        cc[0] += imp
        cc[1] += clk
        if all_traffic or tr == traffic:
            sel_imp += imp
            sel_clk += clk
            is_task = pg == "/points.html"
            if is_task:
                sel_task += clk
            else:
                sel_ord += clk
            dc = day_counts[d]; dc[0] += imp; dc[1] += clk
            pc = page_counts[pg]; pc[0] += imp; pc[1] += clk
            sc = slot_counts[pl]; sc[0] += imp; sc[1] += clk
            ac = ad_counts[aid]; ac[0] += imp; ac[1] += clk
            if is_task:
                ac[2] += clk
            else:
                ac[3] += clk
            dtc = det_counts[(aid, pl, pg)]; dtc[0] += imp; dtc[1] += clk
            if is_task:
                dtc[2] += clk
            else:
                dtc[3] += clk

    sql = _VISITOR_SQL.format(filters=filters)
    for vis, d, tr, aid, pl, pg in visitor_rows(con, days_with_events, sql, params):
        raw_uv.add(None, vis)
        cls_uv.add(tr, vis)
        if all_traffic or tr == traffic:
            day_uv.add(d, vis)
            page_uv.add(pg, vis)
            slot_uv.add(pl, vis)
            ad_uv.add(aid, vis)
            det_uv.add((aid, pl, pg), vis)

    raw_visitors = raw_uv[None]
    sel_visitors = raw_visitors if all_traffic else cls_uv[traffic]
    summary = metrics(sel_imp, sel_clk, sel_visitors)
    source_summary = {"task_clicks": sel_task, "ordinary_clicks": sel_ord} if sponsor_id is None else None
    raw = metrics(raw_imp, raw_clk, raw_visitors)
    zero = {"impressions": 0, "clicks": 0, "visitors": 0, "ctr": 0}
    classes = {
        key: metrics(cls_counts[key][0], cls_counts[key][1], cls_uv[key]) if key in cls_counts else zero
        for key in ("clean", "automated", "internal", "unknown")
    }
    trends = {d: metrics(c[0], c[1], day_uv[d]) for d, c in day_counts.items()}
    pages = [{"page": pg, "label": PAGE_LABELS.get(pg, pg), **metrics(c[0], c[1], page_uv[pg])}
             for pg, c in page_counts.items()]
    slots = [{"placement": pl, "label": advertising.SLOTS.get(pl, {"label": pl})["label"],
              **metrics(c[0], c[1], slot_uv[pl])}
             for pl, c in slot_counts.items()]
    details = [
        {"ad_id": aid, "placement": pl, "page": pg, **metrics(c[0], c[1], det_uv[(aid, pl, pg)])}
        | ({"task_clicks": c[2], "ordinary_clicks": c[3]} if sponsor_id is None else {})
        for (aid, pl, pg), c in det_counts.items()
    ]
    campaigns = {
        aid: metrics(c[0], c[1], ad_uv[aid])
        | ({"task_clicks": c[2], "ordinary_clicks": c[3]} if sponsor_id is None else {})
        for aid, c in ad_counts.items()
    }

    # Days before the module existed are unmeasured, rather than measured zeroes.
    days, cursor = [], max(start, datetime.fromtimestamp(started, TZ).date())
    while cursor <= end:
        days.append({"day": cursor.isoformat(), **trends.get(cursor.isoformat(), zero)})
        cursor += timedelta(days=1)
    return ({"click_sources": source_summary} if source_summary is not None else {}) | {
        "start": start_iso, "end": end_iso, "timezone": "Asia/Shanghai", "started_at": started,
        "traffic": traffic, "summary": summary, "raw": raw, "classes": classes,
        "trend": days, "pages": sorted(pages, key=lambda r: -r["impressions"]), "placements": slots,
        "campaigns": campaigns,
        "details": sorted(details, key=lambda r: (-r["impressions"], r["ad_id"], r["placement"], r["page"])),
    }


def _ad_options(con, owned):
    # Keep labels outside cached metrics so renames, removals and reassignment
    # are visible immediately, without invalidating historical visitor counts.
    if owned == ():
        return {}
    scope = " IN (" + ",".join("?" for _ in owned) + ")" if owned else ""
    history = con.execute("SELECT ad_id,ad_title FROM ad_traffic_ads" +
                          (" WHERE ad_id" + scope if scope else "") + " ORDER BY last_at", owned or ())
    options = {aid: {"id": aid, "title": title, "name": "已移除的广告", "deleted": True}
               for aid, title in history}
    rows = con.execute("SELECT id,json_extract(data,'$.title'),json_extract(data,'$.name'),"
                       "json_extract(data,'$.placement') FROM entities WHERE kind='ads'" +
                       (" AND id" + scope if scope else "") + " ORDER BY updated DESC", owned or ())
    for aid, title, name, placement in rows:
        options[aid] = {"id": aid, "title": title or "", "name": (name or "") if owned is None else title,
                        "placement": placement or "", "deleted": False}
    return options


def report(db, start, end, ad_id="", placement="", page="", traffic="clean", sponsor_id=None):
    ensure_schema(db)
    today = datetime.now(TZ).date()
    start, end = start or today - timedelta(days=29), end or today
    if end < start or (end - start).days >= 366:
        raise HTTPException(422, "请选择结束不早于开始、最多 366 天的日期范围")
    if (placement and placement not in advertising.SLOTS) or (page and page not in PAGE_LABELS):
        raise HTTPException(422, "页面或广告位置不正确")
    key = (start.isoformat(), end.isoformat(), ad_id, placement, page, traffic, sponsor_id)
    with report_connection(db) as con:
        started = con.execute("SELECT started FROM ad_traffic_meta WHERE id=1").fetchone()[0]
        filters, params = "", []
        owned = None
        if sponsor_id is not None:
            owned = tuple(r[0] for r in con.execute(
                "SELECT a.ad_id FROM sponsor_ads a JOIN sponsor_accounts s ON s.id=a.account_id "
                "WHERE s.id=? AND s.enabled=1 ORDER BY a.ad_id", (sponsor_id,)))
            if not owned or (ad_id and ad_id not in owned):
                filters = " AND 0"
            elif not ad_id:
                filters = " AND ad_id IN (SELECT ad_id FROM sponsor_ads WHERE account_id=?)"
                params.append(sponsor_id)
        for column, value in (("ad_id", ad_id), ("placement", placement), ("page", page)):
            if value:
                filters += f" AND {column}=?"
                params.append(value)

        # Include all traffic classes: the response also contains raw and classes.
        events = con.execute("SELECT COALESCE(SUM(impressions+clicks),0) FROM ad_traffic_daily "
                             "WHERE day BETWEEN ? AND ?" + filters, (key[0], key[1], *params)).fetchone()[0]
        options = _ad_options(con, owned)
        data = _cache_for(db).get(key, (started, owned), lambda: _compute_report(
            con, start, end, started, filters, params, traffic, sponsor_id),
            events=events, live=start <= today <= end)

    campaigns = data.pop("campaigns")
    zero = metrics()
    if sponsor_id is None:
        zero.update(task_clicks=0, ordinary_clicks=0)
    ads = [r | campaigns.get(r["id"], zero) for r in options.values() if not ad_id or r["id"] == ad_id]
    data["ads"] = sorted(ads, key=lambda r: -r["impressions"])
    data["options"] = {"ads": list(options.values()), "pages": PAGE_LABELS,
                       "placements": {k: row["label"] for k, row in advertising.SLOTS.items()}}
    return data


def register(app, db, session, active):
    ensure_schema(db)

    @app.post("/api/public/advertising/events")
    def collect(spec: Batch, request: Request):
        if request.headers.get("origin") != str(request.base_url).rstrip("/"):
            raise HTTPException(403, "不允许跨站统计")
        cookie = request.cookies.get(COOKIE, "")
        if not re.fullmatch(r"[a-zA-Z0-9_-]{32,100}", cookie):
            raise HTTPException(403, "统计凭据已失效，请刷新页面")
        visitor, current = visitor_hash(db, cookie), now()
        accepted, duplicates, rejected = 0, 0, 0
        with db.connect(write=True) as con:
            if con.execute("SELECT COUNT(*) FROM ad_traffic WHERE visitor=? AND at>?", (visitor, current - 60)).fetchone()[0] >= 300:
                raise HTTPException(429, "统计请求过于频繁")
            for event in spec.events:
                try:
                    ticket = json.loads(db.cipher.decrypt(event.token.encode()).decode())
                except (InvalidToken, ValueError, UnicodeError):
                    rejected += 1
                    continue
                if not isinstance(ticket, dict) or ticket.get("visitor") != visitor or not isinstance(ticket.get("expires"), (int, float)) or ticket["expires"] < current or ticket.get("page") != event.page or event.page not in PAGE_LABELS:
                    rejected += 1
                    continue
                ad = db.get("ads", ticket.get("ad_id", ""), con)
                slot = ticket.get("placement")
                if not ad or not active(ad) or ad.get("booking_status", "published") != "published" or slot not in advertising.targets(ad):
                    rejected += 1
                    continue
                traffic, reason = classify(db, request, event.automated, con)
                row = con.execute("INSERT OR IGNORE INTO ad_traffic VALUES(?,?,?,?,?,?,?,?,?,?,?)", (
                    current, datetime.fromtimestamp(current, TZ).date().isoformat(), ticket["ad_id"], ad["title"], slot,
                    event.page, event.kind, visitor, event.view_id, traffic, reason))
                if row.rowcount:
                    accepted += 1
                else:
                    duplicates += 1
        return {"accepted": accepted, "duplicates": duplicates, "rejected": rejected}

    @app.get("/api/admin/advertising/analytics")
    def analytics(start: date | None = None, end: date | None = None, ad_id: str = "", placement: str = "", page: str = "",
                  traffic: Literal["clean", "all", "automated", "internal", "unknown"] = "clean", user=Depends(session)):
        return report(db, start, end, ad_id, placement, page, traffic)
