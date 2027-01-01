"""Readable public HTML for visitors and crawlers; never render private records."""
import json
import math
import re
from datetime import datetime, timezone
from html import escape
from urllib.parse import urlencode
from xml.etree import ElementTree as ET

from .core import ROOT, day
from .report_quality import IDENTITY_LABELS, PROTOCOL_TITLES
from .stability import KINDS

ORIGIN = "https://www.modeltool.cn"
DESCRIPTION = "查看中转站检测日报、公开报告和稳定性观察，分别了解请求完成情况、响应速度、能力测试与模型指纹结果。"


def link(**query):
    return "/relays.html" + ("?" + urlencode(query) if query else "")


def public_rows(db, report_id=None):
    rows = db.report_rows(summary=True, key=report_id, published=True)
    if report_id:
        rows = list(rows)  # Primary-key lookup, at most one public report.
        if not rows:
            return {}, []
        station_id = rows[0]["station_id"]
        station = db.get("stations", station_id)
        station_rows = [dict(station, id=station_id)] if station else []
    else:
        station_rows = db.list("stations")
    stations = {s["id"]: {k: s.get(k, "") for k in ("id", "name", "domain", "description", "order")}
                for s in station_rows if s.get("visible")}
    reports = []
    for row in rows:
        if row["station_id"] not in stations:
            continue
        result = row["result"]
        reports.append({k: result.get(k) for k in
                        ("model", "time", "kind", "score", "ability", "identity", "level", "protocol_tested")}
                       | {"id": row["id"], "station_id": row["station_id"], "demo": bool(row.get("demo"))})
    reports.sort(key=lambda r: str(r.get("time") or ""), reverse=True)
    return stations, reports


def number(value):
    return str(value) if type(value) in (int, float) and math.isfinite(value) else None


def verdict(report):
    parts = []
    if report.get("protocol_tested"):
        parts.append("中转站功能：" + PROTOCOL_TITLES.get(report.get("level"), "暂无法判断"))
    identity = report.get("identity") or {}
    parts.append("模型指纹：" + IDENTITY_LABELS.get(identity.get("status"), "未测指纹"))
    score = number((report.get("ability") or {}).get("score"))
    if score is not None:
        parts.append("能力分数：" + score)
    elif not report.get("protocol_tested") and report.get("kind") not in ("site_trace", "site_pelican", "pelican"):
        score = number(report.get("score"))
        if score is not None:
            parts.append("本项得分：" + score)
    return "；".join(parts)


def report_heading(db, site, report):
    from .public_report_feed import PUBLISHED, REPORT_TIME, STATION_ID

    kind = KINDS.get(report.get("kind"), "检测报告")
    model = report.get("model") or ""
    heading = f"{site['name']} · {model} · {kind}"
    when = report.get("time")
    if not when:
        return f"{heading} · 报告编号 {report['id']}"

    # The public time index narrows this to reports with the same timestamp.
    with db.connect() as con:
        rows = con.execute(f"""
            SELECT id, json_extract(data,'$.result.kind') FROM report_summaries
            WHERE {PUBLISHED} AND {REPORT_TIME}=?
              AND COALESCE(json_extract(data,'$.result.model'),'')=?
              AND {STATION_ID} IN (
                  SELECT id FROM entities WHERE kind='stations'
                  AND json_extract(data,'$.visible')=1 AND json_extract(data,'$.name')=?)
            ORDER BY observed, id
        """, (when, model, site["name"]))
        matches = [key for key, test in rows if KINDS.get(test, "检测报告") == kind]
    heading += f" · {when}"
    if len(matches) > 1 and report["id"] in matches:
        heading += f"（第{matches.index(report['id']) + 1}份）"
    return heading


def render(db, template, path, query, observations=None):
    from .public_report_feed import PAGE_SIZE, report_counts, report_rows, visible_stations
    station = query.get("station", "")
    report_id = query.get("id", "") if path == "relays.html" else ""
    preview_total = None
    gallery = None
    if path == "relays.html" and not report_id and query.get("view") == "artworks":
        from .public_report_feed import artwork_page
        stations = visible_stations(db)
        station = ""
        gallery = artwork_page(db, stations, query)
        reports = [dict(row, station_id=row["stationId"]) for row in gallery["reports"]]
        preview_total, page, pages = gallery["total"], gallery["page"], gallery["pages"]
        payload = json.dumps(gallery, ensure_ascii=False, separators=(",", ":")).replace("<", "\\u003c")
        template = template.replace("</head>", '<script type="application/json" id="artwork-data">' + payload + '</script></head>')
    elif path == "relays.html" and not report_id and query.get("view") != "stability":
        requested_date = query.get("date", "")
        try:
            valid_date = datetime.strptime(requested_date, "%Y-%m-%d").strftime("%Y-%m-%d") == requested_date
        except (ValueError, TypeError):
            valid_date = False
        date = requested_date if valid_date else day()
        stations = visible_stations(db)
        with db.connect() as con:
            con.execute("BEGIN")
            preview_total = sum(r["total"] for r in report_counts(con, stations, station) if r["day"] == date)
            pages = max(1, math.ceil(preview_total / PAGE_SIZE))
            requested_page = query.get("page", "")
            page = min(pages, max(1, int(requested_page))) if requested_page.isascii() and requested_page.isdigit() and len(requested_page) < 12 else 1
            reports = [dict(row, station_id=row["stationId"]) for row in
                       report_rows(con, stations, date, station, PAGE_SIZE, (page - 1) * PAGE_SIZE)]
    elif path == "stations.html" or (not report_id and query.get("view") == "stability"):
        stations = visible_stations(db)
        with db.connect() as con:
            reports = [dict(row, station_id=row["stationId"]) for row in
                       report_rows(con, stations, station=station, limit=30)]
    else:
        stations, reports = public_rows(db, report_id or None)
    selected = reports[0] if report_id and reports else None
    site = next((s for s in stations.values() if s["domain"] == station), None) if station else None
    if (report_id and not selected) or (not report_id and station and not site):
        return None
    canonical = "/" + path
    heading = "中转站列表" if path == "stations.html" else "中转检测日报"
    description = DESCRIPTION
    if selected:
        site = stations[selected["station_id"]]
        reports = [selected]
        heading = report_heading(db, site, selected)
        canonical = link(id=selected["id"])
        description = f"{site['name']}（{site['domain']}）的公开检测报告。" + verdict(selected)
        details = []
        try:
            report_date = datetime.fromisoformat(selected.get("time") or "").date()
        except (TypeError, ValueError):
            report_date = None
        if report_date:
            details.append(f"检测日期为 {report_date}")
        model = selected.get("model")
        if isinstance(model, str) and model.strip():
            details.append(f"本次请求模型为 {model.strip()}")
        if details:
            description += "。" + "，".join(details)
        description += "。可在同一站点的历史报告中找到其他日期的结果，按相同模型和检测项目逐次核对。单次记录对应当时的接口表现，近七天抽样情况可在该站的稳定性观察中查看。"
    elif gallery:
        heading = "中转站鹈鹕骑车作品"
        description = "查看各中转站、模型在测试中生成的已公开作品，支持 SVG、2D 和 3D。可按站点、模型、日期和作品类型筛选，打开报告查看代码结构分和测试结果。"
        pagination_query = {"view": "artworks", **gallery["filters"]}
        canonical = link(view="artworks", **({"page": page} if page > 1 and not gallery["filters"] else {}))
    elif site:
        reports = [r for r in reports if r["station_id"] == site["id"]]
        heading = site["name"] + " · 公开检测报告"
        canonical = link(station=site["domain"])
        description = f"查看{site['name']}（{site['domain']}）的公开检测记录、能力与模型指纹结果。"
    elif query.get("view") == "stability" and path == "relays.html":
        heading = "中转站稳定性观察"
        canonical = link(view="stability")
    elif path == "relays.html":
        date = query.get("date", "")
        try:
            valid_date = datetime.strptime(date, "%Y-%m-%d").strftime("%Y-%m-%d") == date
        except (ValueError, TypeError):
            valid_date = False
        date = date if valid_date else day()
        reports = [r for r in reports if str(r.get("time") or "").startswith(date)]
        heading = date + " 中转检测日报"
        description += "可按日期查看当天测了哪些中转站和模型，并打开每次检测的完整报告。"
        description += "日报按站点列出当日记录，报告里可以核对请求的模型、检测时间和分项结论。想了解同一接口在其他时段的表现，还可以从站点档案回看其他日期的公开记录。"
        if valid_date:
            canonical = link(date=date)
    elif path == "stations.html":
        description += "可按名称或域名查找中转站，查看该站历次公开检测记录和近七天的稳定性观察。"
        description += "遇到名字相似的站点，可以先核对完整域名，再进入档案查看具体日期、请求模型和当次公开报告里的分项检测结论，或对照同一站点不同时段的抽样结果。"
    if preview_total is not None and not gallery:
        pagination_query = {"date": date}
        if station:
            pagination_query["station"] = station
        if page > 1:
            canonical = link(**pagination_query, page=page)
    visible = reports[:30]
    ordered = sorted(stations.values(), key=lambda s: (s.get("order") or 0, s["domain"]))
    pieces = [f'<main class="container" id="public-relay-summary"><section class="panel"><div class="panel-bd"><h1>{escape(heading)}</h1>',
              '<p>能力测试、模型指纹与中转站功能分别展示。稳定性观察来自定时抽样，不代表连续在线率；指纹相符不等于保证模型未被替换。</p>',
              '<nav aria-label="公开检测导航"><a href="/relays.html">检测日报</a> · <a href="/relays.html?view=stability">稳定性观察</a> · <a href="/stations.html">中转站列表</a></nav>']
    if site:
        pieces.append(f'<h2>{escape(site["name"])}</h2><p>{escape(site["domain"])}</p>')
        if site.get("description"):
            pieces.append('<p>' + escape(str(site["description"])) + '</p>')
    elif not gallery:
        pieces.append('<h2>已公开的中转站</h2><ul>')
        for s in ordered:
            pieces.append(f'<li><a href="{escape(link(station=s["domain"]))}">{escape(s["name"])}</a> — {escape(s["domain"])}</li>')
        pieces.append('</ul>')
    if query.get("view") == "stability" and path == "relays.html" and not selected:
        from .stability import public_summary, snapshot
        read = observations.get if observations is not None else snapshot
        observation = read(db, str(query.get("model", ""))[:150], str(query.get("test", ""))[:64])
        # Keep this outside #app: the initial page paint replaces the crawlable preview.
        payload = json.dumps(public_summary(observation), ensure_ascii=False, separators=(",", ":")).replace("<", "\\u003c")
        template = template.replace("</head>", '<script type="application/json" id="stability-data">' + payload + '</script></head>')
        test_label = next((t["label"] for t in observation["tests"] if t["id"] == observation["selected_test"]), "暂无有效样本")
        pieces.append('<h2>近 7 天抽样观察</h2><p>' + escape(f'{observation["start"]} 至 {observation["end"]}（北京时间） · {observation["selected_model"]} · {test_label}') + '</p><ul>')
        for stats in observation["stations"]:
            if site and stats["station"]["id"] != site["id"]:
                continue
            total, completed = stats["samples"], stats["completed"]
            rate = f'{completed / total:.1%}' if total else "暂无样本"
            sample_note = "样本充分" if stats["eligible"] else "样本积累中"
            label = f'{stats["station"]["name"]}：完成 {completed}/{total} 次，完成率 {rate}，{sample_note}'
            pieces.append('<li>' + escape(label) + '</li>')
        pieces.append('</ul>')
    pieces.append('<h2>公开检测记录</h2>')
    if not visible:
        pieces.append('<p>当前条件下暂无公开报告，可以进入各站档案查看历史记录。</p>')
    items = []
    for report in visible:
        s = stations[report["station_id"]]
        name = f'{s["name"]} · {report.get("model") or ""} · {KINDS.get(report.get("kind"), "检测报告")}'
        url = link(id=report["id"])
        pieces.append(f'<article><h3><a href="{escape(url)}">{escape(name)}</a></h3><p>{escape(str(report.get("time") or ""))} · {escape(s["domain"])}</p><p>{escape(verdict(report))}</p>'
                      + ('<p>演示数据，不代表真实服务表现。</p>' if report["demo"] else '') + '</article>')
        items.append({"@type": "ListItem", "position": len(items) + 1, "name": name, "url": ORIGIN + url})
    if preview_total is not None and preview_total > len(visible):
        pieces.append(f'<p>共有 {preview_total} 份匹配报告，当前显示第 {page} 页。</p>')
        pieces.append('<nav aria-label="报告分页">')
        if page > 1:
            previous_query = pagination_query if page == 2 else dict(pagination_query, page=page - 1)
            pieces.append(f'<a href="{escape(link(**previous_query))}">上一页</a> ')
        if page < pages:
            pieces.append(f'<a href="{escape(link(**pagination_query, page=page + 1))}">下一页</a>')
        pieces.append('</nav>')
    elif len(reports) > len(visible):
        pieces.append(f'<p>共有 {len(reports)} 份匹配报告，这里列出最近 {len(visible)} 份；启用 JavaScript 可使用完整筛选与报告详情。</p>')
    pieces.append('</div></section></main>')
    schema = {"@context": "https://schema.org", "@type": "CollectionPage", "name": heading, "url": ORIGIN + canonical,
              "description": description, "mainEntity": {"@type": "ItemList", "itemListElement": items}}
    encoded = json.dumps(schema, ensure_ascii=False).replace("&", "\\u0026").replace("<", "\\u003c").replace(">", "\\u003e")
    html = template.replace('<div id="app"></div>', '<div id="app">' + ''.join(pieces) + '</div>')
    title = heading + " | 大模型降智检测"
    html = re.sub(r'<title>.*?</title>', lambda _: '<title>' + escape(title) + '</title>', html, count=1)
    for attribute, name, content in (("name", "description", description), ("property", "og:title", title),
                                     ("name", "twitter:title", title), ("property", "og:description", description),
                                     ("name", "twitter:description", description), ("property", "og:url", ORIGIN + canonical)):
        pattern = r'<meta ' + attribute + '="' + re.escape(name) + r'" content="[^"]*">'
        html = re.sub(pattern, lambda _: f'<meta {attribute}="{name}" content="{escape(content)}">', html, count=1)
    html = re.sub(r'<link rel="canonical" href="[^"]*">', lambda _: f'<link rel="canonical" href="{escape(ORIGIN + canonical)}">', html, count=1)
    return html.replace('</head>', '<script type="application/ld+json">' + encoded + '</script></head>')


def example_pages(source_root=ROOT):
    path = source_root / 'js' / 'examples.js'
    if not path.is_file():
        return {}
    source = path.read_text(encoding='utf-8')
    block = source.split('items:', 1)[1].split('source:', 1)[0]
    return {ident: model for ident, model in re.findall(r'\{\s*id:\s*"([a-zA-Z0-9_.-]+)",\s*model:\s*"([^"<>]+)"', block)
            if (source_root / 'works' / (ident + '.html')).is_file()}


def render_example(template, ident):
    model = example_pages().get(ident)
    if not model:
        return None
    canonical = ORIGIN + '/examples.html?' + urlencode({'id': ident})
    title = model + ' 鹈鹕作品分析 - 评分依据 | 大模型降智检测'
    description = '查看 ' + model + ' 的公开鹈鹕作品和评分依据。作品来自公开数据集，不代表本站 API 实测结果。'
    search_description = description + '页面提供作品预览和逐项代码结构分，可以核对车轮、车架与脚踏的位置，再看哪些 SVG 元素或动画代码得了分。模型名沿用数据集标注，作品许可和来源可在预览下方查看，也可以打开其他模型的作品比较同一道题。'
    template = re.sub(r'<title>.*?</title>', lambda _: '<title>' + escape(title) + '</title>', template, count=1)
    template = re.sub(r'<link rel="canonical" href="[^"]*">', lambda _: '<link rel="canonical" href="' + escape(canonical) + '">', template, count=1)
    for attribute, key, value in (('name', 'description', search_description), ('property', 'og:title', title), ('property', 'og:description', search_description), ('name', 'twitter:description', search_description), ('property', 'og:url', canonical)):
        template = re.sub(r'<meta ' + attribute + '="' + key + '" content="[^"]*">', lambda _, a=attribute, k=key, v=value: '<meta ' + a + '="' + k + '" content="' + escape(v) + '">', template, count=1)
    summary = '<main class="container" id="public-example-summary"><h1>' + escape(model) + ' 鹈鹕作品分析</h1><p>' + escape(description) + '</p><p>启用 JavaScript 可查看作品预览和结构评分。</p><a href="/examples.html">查看全部公开案例</a></main>'
    return template.replace('<div id="app"></div>', '<div id="app">' + summary + '</div>')


def public_proposals(db):
    with db.connect() as con:
        return [dict(row) for row in con.execute("""SELECT p.id,p.domain,p.updated,
            json_extract(p.data,'$.name') name,json_extract(p.data,'$.description') description,
            json_extract(p.data,'$.status') status,
            (SELECT COUNT(*) FROM proposal_comments c WHERE c.proposal_id=p.id AND c.visible=1) comments,
            (SELECT MAX(c.created) FROM proposal_comments c WHERE c.proposal_id=p.id AND c.visible=1) last_comment
            FROM proposals p WHERE json_extract(p.data,'$.visible')=1 ORDER BY p.updated DESC,p.id""")]


def render_proposals(db, template, ident=''):
    from .proposals import STATUSES
    rows = public_proposals(db)
    if ident:
        rows = [row for row in rows if row['id'] == ident]
        if not rows:
            return None
    heading = (rows[0]['name'] + ' · 收录提案') if ident else '收录提案 · 一起选出下一家检测中转站'
    canonical = ORIGIN + '/proposals.html' + ('?' + urlencode({'id': ident}) if ident else '')
    pieces = ['<main class="container" id="public-proposal-summary"><h1>' + escape(heading) + '</h1>']
    for row in rows[:30]:
        url = '/proposals.html?' + urlencode({'id': row['id']})
        pieces.append('<article><h2><a href="' + escape(url) + '">' + escape(row['name']) + '</a></h2><p>' + escape(row['domain']) + ' · ' + escape(STATUSES.get(row['status'], row['status'] or '征集中')) + '</p><p>' + escape(row['description'] or '') + '</p></article>')
    if ident:
        with db.connect() as con:
            comments = con.execute('SELECT author,content FROM proposal_comments WHERE proposal_id=? AND visible=1 ORDER BY created DESC,id DESC LIMIT 30', (ident,)).fetchall()
        for comment in comments:
            pieces.append('<p><strong>' + escape(comment['author']) + '</strong>：' + escape(comment['content']) + '</p>')
    pieces.append('<a href="/proposals.html">全部公开提案</a></main>')
    template = re.sub(r'<title>.*?</title>', lambda _: '<title>' + escape(heading) + ' | 大模型降智检测</title>', template, count=1)
    template = re.sub(r'<link rel="canonical" href="[^"]*">', lambda _: '<link rel="canonical" href="' + escape(canonical) + '">', template, count=1)
    return template.replace('<div id="app"></div>', '<div id="app">' + ''.join(pieces) + '</div>')


def public_inventory(db, template, source_root=ROOT):
    """Canonical public URLs shared by sitemap and IndexNow; no private records."""
    from hashlib import sha256
    from urllib.parse import urlsplit
    namespace = 'http://www.sitemaps.org/schemas/sitemap/0.9'
    frequencies = {node.findtext('{' + namespace + '}loc'): node.findtext('{' + namespace + '}changefreq') or 'weekly'
                   for node in ET.fromstring(template)}
    entries = {}

    def put(url, modified, frequency='weekly', revision=None):
        parsed = urlsplit(url)
        if parsed.scheme != 'https' or parsed.netloc != 'www.modeltool.cn' or parsed.fragment:
            return
        previous = entries.get(url)
        if previous:
            modified = max(previous['modified'], modified)
        entries[url] = {'loc': url, 'modified': modified, 'changefreq': frequency,
                        'revision': revision or repr(modified)}

    for path in sorted(source_root.glob('*.html')):
        html = path.read_text(encoding='utf-8')
        if re.search(r'<meta\s+name=["\']robots["\'][^>]*content=["\'][^"\']*noindex', html, re.I):
            continue
        match = re.search(r'<link\s+rel=["\']canonical["\']\s+href=["\']([^"\']+)', html, re.I)
        if match:
            put(match[1], path.stat().st_mtime, frequencies.get(match[1], 'weekly'))

    stations, reports = public_rows(db)
    with db.connect() as con:
        modified = {(kind, ident): value for kind, ident, value in con.execute("SELECT kind,id,updated FROM entities WHERE kind IN ('stations','reports')")}

    def page_time(name):
        path = source_root / name
        return path.stat().st_mtime if path.is_file() else 0

    def collection(url, selected, station_ids):
        times = [page_time('relays.html')] + [modified.get(('reports', row['id']), 0) for row in selected] + [modified.get(('stations', ident), 0) for ident in station_ids]
        parts = sorted([['report', row['id'], modified.get(('reports', row['id']), 0)] for row in selected] +
                       [['station', ident, modified.get(('stations', ident), 0)] for ident in station_ids])
        revision = sha256(json.dumps([page_time('relays.html'), parts], sort_keys=True).encode()).hexdigest()
        put(url, max(times), 'daily', revision)

    collection(ORIGIN + link(), reports, stations)
    collection(ORIGIN + link(view='stability'), reports, stations)
    collection(ORIGIN + '/stations.html', reports, stations)
    for station in stations.values():
        collection(ORIGIN + link(station=station['domain']), [row for row in reports if row['station_id'] == station['id']], [station['id']])
    dates = {}
    for report in reports:
        value = max(modified.get(('reports', report['id']), 0), modified.get(('stations', report['station_id']), 0))
        put(ORIGIN + link(id=report['id']), value)
        date = str(report.get('time') or '')[:10]
        try:
            if datetime.strptime(date, '%Y-%m-%d').strftime('%Y-%m-%d') == date:
                dates.setdefault(date, []).append(report)
        except ValueError:
            pass
    for date, selected in dates.items():
        collection(ORIGIN + link(date=date), selected, {row['station_id'] for row in selected})
    proposals = public_proposals(db)
    proposal_revisions = []
    for proposal in proposals:
        value = max(proposal['updated'], proposal['last_comment'] or 0)
        revision = json.dumps([proposal['updated'], proposal['comments'], proposal['last_comment']])
        proposal_revisions.append([proposal['id'], revision])
        put(ORIGIN + '/proposals.html?' + urlencode({'id': proposal['id']}), value, 'daily', revision)
    if proposals:
        put(ORIGIN + '/proposals.html', max([page_time('proposals.html')] + [max(row['updated'], row['last_comment'] or 0) for row in proposals]), 'daily',
            sha256(json.dumps(proposal_revisions).encode()).hexdigest())
    for ident in example_pages(source_root):
        value = max(page_time('examples.html'), page_time('js/examples.js'), page_time('works/' + ident + '.html'))
        put(ORIGIN + '/examples.html?' + urlencode({'id': ident}), value, 'monthly')
    return [dict(entry, lastmod=datetime.fromtimestamp(entry['modified'], timezone.utc).isoformat(timespec='seconds')) for _, entry in sorted(entries.items())]


def sitemap(db, template):
    namespace = "http://www.sitemaps.org/schemas/sitemap/0.9"
    ET.register_namespace("", namespace)
    root = ET.Element(f"{{{namespace}}}urlset")
    for entry in public_inventory(db, template):
        node = ET.SubElement(root, f"{{{namespace}}}url")
        ET.SubElement(node, f"{{{namespace}}}loc").text = entry['loc']
        ET.SubElement(node, f"{{{namespace}}}lastmod").text = entry['lastmod']
        ET.SubElement(node, f"{{{namespace}}}changefreq").text = entry['changefreq']
    return ET.tostring(root, encoding="utf-8", xml_declaration=True)
