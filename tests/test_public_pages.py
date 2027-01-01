import json
import re
import tempfile
import unittest
from unittest.mock import patch
from urllib.parse import quote
from xml.etree import ElementTree as ET

from fastapi.testclient import TestClient

from backend.app import create_app
from backend.core import day


class PublicPagesTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.app = create_app(self.temp.name)
        self.db = self.app.state.db
        self.client = TestClient(self.app, base_url="http://127.0.0.1")
        self.site("visible", "公开站点", "public.example", True)
        self.site("hidden", "隐藏站点秘密", "hidden.example", False)
        self.report("public-report", "visible", "published")
        self.report("hidden-report", "hidden", "published")
        self.report("draft-report", "visible", "draft")
        self.report("billing-report", "visible", "published", excluded_reason="billing")

    def tearDown(self):
        self.client.close()
        self.temp.cleanup()

    def site(self, key, name, domain, visible):
        self.db.save("stations", key, {"name": name, "domain": domain, "visible": visible, "order": 0,
                                      "description": "站点简介", "models": ["test-model"],
                                      "base_url": "https://private.example/v1", "key_cipher": "secret-key-cipher",
                                      "internal_note": "内部备注秘密"})

    def report(self, key, site, status, **fields):
        self.db.save("reports", key, {"station_id": site, "status": status,
            "review_note": "审核备注秘密", **fields,
            "result": {"kind": "site_candy", "model": "test-model", "time": day() + " 10:30",
                       "score": 90, "ability": {"score": 90}, "level": "ok", "raw": "原始回答秘密",
                       "sections": [{"kind": "candy", "response": "题目回答秘密"}]}})

    def test_artworks_only_page_visible_matching_records_and_reuse_preview(self):
        for index in range(15):
            self.db.save("reports", f"art-{index}", {
                "station_id": "hidden" if index == 10 else "visible",
                "status": "draft" if index == 11 else "published",
                "excluded_reason": "billing" if index == 12 else "",
                "result": {"model": "Mixed%Case", "time": day() + f" 09:{index:02}",
                           "artwork": {"available": index != 13, "mode": "svg" if index != 14 else "three",
                                       "html": "secret-html", "checks": ["secret-checks"]}}})
        query = "&mode=svg&q=mixed%25&date=" + day()
        with patch.object(self.db, "report_rows", side_effect=AssertionError("unbounded query")):
            first = self.client.get("/api/public/artworks?" + query).json()
            second = self.client.get("/api/public/artworks?page=2" + query).json()
            html = self.client.get("/relays.html?view=artworks&page=2" + query).text
        self.assertEqual(first["total"], 10)
        self.assertEqual(len(first["reports"]), 8)
        self.assertEqual([r["id"] for r in second["reports"]], ["art-1", "art-0"])
        self.assertEqual(json.loads(re.search(r'id="artwork-data">(.*?)</script>', html).group(1)), second)
        self.assertIn("上一页", html)
        self.assertNotIn("secret-", html)
        self.assertNotIn("hidden.example", html)
        self.assertEqual(self.client.get("/api/public/artworks?q=公开站点&page=999").json()["page"], 2)
        self.assertEqual(self.client.get("/api/public/artworks?q=missing").json()["total"], 0)

    def test_html_without_javascript_has_public_content_and_indexing(self):
        for path in ("/relays.html", "/stations.html"):
            response = self.client.get(path)
            self.assertEqual(response.status_code, 200)
            self.assertIn('content="index,follow,max-image-preview:large"', response.text)
            self.assertIn('id="public-relay-summary"', response.text)
            self.assertIn("公开站点", response.text)
            self.assertIn("public.example", response.text)
            self.assertIn("test-model", response.text)
            self.assertIn("能力分数：90", response.text)
            self.assertNotIn("noindex", response.text)
            self.assertNotIn("当前包含用于预览效果的模拟案例", response.text)

    def test_private_content_never_enters_html_or_sitemap(self):
        for path in ("/relays.html", "/stations.html", "/sitemap.xml", "/llms.txt"):
            text = self.client.get(path).text
            for secret in ("hidden.example", "hidden-report", "draft-report", "billing-report", "secret-key-cipher",
                           "原始回答秘密", "题目回答秘密", "内部备注秘密", "审核备注秘密", "private.example"):
                self.assertNotIn(secret, text)

    def test_report_and_station_views_have_matching_content_and_canonicals(self):
        report = self.client.get("/relays.html?id=public-report&release=test").text
        self.assertIn('href="https://www.modeltool.cn/relays.html?id=public-report"', report)
        heading = f"公开站点 · test-model · 糖果测试 · {day()} 10:30"
        self.assertIn(f"<title>{heading} | 大模型降智检测</title>", report)
        station = self.client.get("/relays.html?station=public.example").text
        self.assertIn('href="https://www.modeltool.cn/relays.html?station=public.example"', station)
        self.assertIn("站点简介", station)
        schema = json.loads(re.search(r'<script type="application/ld\+json">(.*?)</script>', report).group(1))
        self.assertEqual(schema["mainEntity"]["itemListElement"][0]["url"], "https://www.modeltool.cn/relays.html?id=public-report")
        self.assertEqual(schema["name"], heading)

    def test_only_matching_public_reports_at_the_same_time_get_numbers(self):
        self.report("repeat", "visible", "published")
        self.db.save("reports", "other", {"station_id": "visible", "status": "published",
            "result": {"kind": "site_relay", "model": "test-model", "time": day() + " 10:30"}})
        titles = []
        for key in ("public-report", "repeat", "other"):
            page = self.client.get("/relays.html?id=" + key).text
            title = re.search(r"<title>(.*?)</title>", page).group(1)
            self.assertIn(f'property="og:title" content="{title}"', page)
            self.assertIn(f'name="twitter:title" content="{title}"', page)
            titles.append(title)
        self.assertEqual(len(set(titles)), 3)
        self.assertEqual({re.search(r"（第(\d+)份）", t).group(1) for t in titles[:2]}, {"1", "2"})
        self.assertIn("中转站功能检测", titles[2])
        self.assertNotIn("（第", titles[2])

    def test_hidden_draft_and_nonexistent_pages_are_404(self):
        for query in ("id=hidden-report", "id=draft-report", "id=billing-report", "id=missing", "station=hidden.example"):
            response = self.client.get("/relays.html?" + query)
            self.assertEqual(response.status_code, 404, query)

    def test_sitemap_discovers_only_public_reports_and_stations(self):
        response = self.client.get("/sitemap.xml")
        self.assertEqual(response.status_code, 200)
        ns = {"s": "http://www.sitemaps.org/schemas/sitemap/0.9"}
        urls = [node.text for node in ET.fromstring(response.content).findall("s:url/s:loc", ns)]
        self.assertEqual(len(urls), len(set(urls)))
        for suffix in ("/relays.html", "/stations.html", "/relays.html?view=stability",
                       "/relays.html?station=public.example", "/relays.html?id=public-report"):
            self.assertIn("https://www.modeltool.cn" + suffix, urls)
        self.assertEqual(response.headers["cache-control"], "no-store")

    def test_sitemap_covers_new_canonical_pages_date_archives_and_examples(self):
        root = ET.fromstring(self.client.get('/sitemap.xml').content)
        ns = {'s': 'http://www.sitemaps.org/schemas/sitemap/0.9'}
        entries = {node.findtext('s:loc', namespaces=ns): node for node in root}
        expected = ['/relay-apply.html', '/proposals.html', '/relays.html?date=' + day(),
                    '/examples.html?id=claude-opus-5', '/examples.html?id=gpt-5.6-sol', '/examples.html?id=glm-5.2']
        for path in expected:
            self.assertIn('https://www.modeltool.cn' + path, entries)
            self.assertTrue(entries['https://www.modeltool.cn' + path].findtext('s:lastmod', namespaces=ns))
            response = self.client.get(path)
            self.assertEqual(response.status_code, 200, path)
            self.assertIn('href="https://www.modeltool.cn' + path + '"', response.text)
        self.assertEqual(self.client.get('/examples.html?id=missing').status_code, 404)

    def test_search_engine_verification_routes_serve_only_known_public_files(self):
        from backend.indexing import KEY
        for path in ('/indexnow-key.txt', '/' + KEY + '.txt'):
            response = self.client.get(path)
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.text.strip(), KEY)
            self.assertIn('text/plain', response.headers['content-type'])
        self.assertEqual(self.client.get('/BingSiteAuth.xml').status_code, 200)
        for path in ('/encryption.key', '/setup.token', '/private.txt', '/backend/indexing.py', '/indexnow-state.json'):
            self.assertEqual(self.client.get(path).status_code, 404, path)

    def test_public_proposal_details_are_discoverable_and_hidden_discussions_are_private(self):
        with self.db.connect(write=True) as con:
            for ident, visible in [('visible-proposal', True), ('hidden-proposal', False)]:
                data = {'name': ident, 'description':'公开提案描述 <script>', 'status':'collecting', 'visible':visible}
                con.execute('INSERT INTO proposals VALUES(?,?,?,?,?)', (ident,ident+'.example',json.dumps(data),1000,1001))
            con.execute('INSERT INTO proposal_comments VALUES(?,?,?,?,?,?,?)', ('public-comment','visible-proposal','访客','公开讨论',0,1,1002))
            con.execute('INSERT INTO proposal_comments VALUES(?,?,?,?,?,?,?)', ('hidden-comment','visible-proposal','访客','隐藏讨论秘密',0,0,1003))
        sitemap = self.client.get('/sitemap.xml').text
        self.assertIn('/proposals.html?id=visible-proposal', sitemap)
        self.assertNotIn('hidden-proposal', sitemap)
        detail = self.client.get('/proposals.html?id=visible-proposal')
        self.assertEqual(detail.status_code, 200)
        self.assertIn('href="https://www.modeltool.cn/proposals.html?id=visible-proposal"', detail.text)
        self.assertIn('公开讨论', detail.text)
        self.assertNotIn('隐藏讨论秘密', detail.text)
        self.assertIn('&lt;script&gt;', detail.text)
        self.assertEqual(self.client.get('/proposals.html?id=hidden-proposal').status_code, 404)

    def test_user_text_cannot_inject_html_or_structured_data(self):
        name = '站点</script><script>alert(1)</script>\\1'
        self.site("visible", name, "public.example", True)
        text = self.client.get("/relays.html?id=public-report").text
        self.assertNotIn(name, text)
        self.assertIn("&lt;script&gt;alert(1)&lt;/script&gt;", text)
        schema = json.loads(re.search(r'<script type="application/ld\+json">(.*?)</script>', text).group(1))
        self.assertIn(name, schema["name"])

    def test_llms_guide_and_robots_allow_public_pages(self):
        response = self.client.get("/llms.txt")
        self.assertEqual(response.status_code, 200)
        self.assertIn("https://www.modeltool.cn/relays.html", response.text)
        robots = self.client.get("/robots.txt").text
        self.assertIn("Allow: /", robots)
        self.assertNotIn("Disallow: /relays.html", robots)

    def test_directory_and_examples_read_bounded_public_feeds(self):
        for i in range(7):
            self.site(f"s{i}", f"Site {i}", f"{i}.example", True)
        for i in range(5):
            self.report(f"sample{i}", "s0", "published")
        self.db.save("reports", "previous", {"station_id": "s0", "status": "published",
                     "result": {"time": "2020-01-01 11:22", "model": "old-model"}})
        with patch.object(self.db, "report_rows", side_effect=AssertionError("full report scan")):
            self.assertEqual(self.client.get("/stations.html").status_code, 200)
            path = "/api/public/station-directory"
            first = self.client.get(path).json()
            second = self.client.get(path + "?page=2").json()
            self.assertEqual((first["registered"], first["active"], first["report_count"]), (8, 2, 6))
            self.assertEqual((len(first["groups"]), len(second["groups"])), (6, 2))
            self.assertEqual(len({s["id"] for s in first["stations"] + second["stations"]}), 8)
            site = self.client.get(path + "?q=SITE%200").json()
            group, = site["groups"]
            self.assertEqual((group["reportCount"], group["historyCount"], len(group["reports"])), (5, 6, 3))
            self.assertEqual(self.client.get(path + "?category=degraded").json()["total"], 0)
            examples = self.client.get("/api/public/example-reports").json()
            self.assertEqual(len(examples["reports"]), 3)
            for payload in [first, second, examples]:
                for private in ("secret-key-cipher", "hidden.example", "draft-report", "billing-report", "old-model"):
                    self.assertNotIn(private, json.dumps(payload))

    def test_stability_reuses_public_snapshot_and_escapes_embedded_data(self):
        from backend import stability
        self.site("visible", "site</script><script>bad()", "public.example", True)
        with patch.object(self.db, "report_rows", side_effect=AssertionError("full report scan")), \
             patch.object(stability, "snapshot", wraps=stability.snapshot) as compute:
            html = self.client.get("/relays.html?view=stability").text
            payload = re.search(r'id="stability-data">(.*?)</script>', html).group(1)
            self.assertNotIn("<", payload)
            self.assertNotIn("secret-key-cipher", payload)
            self.assertEqual(json.loads(payload), self.client.get("/api/public/stability?summary=true").json())
            self.assertEqual(compute.call_count, 1)
            self.client.get("/api/public/stability?model=test-model")
            self.assertEqual(compute.call_count, 2)

    def test_stability_view_has_observation_context_in_plain_html(self):
        response = self.client.get("/relays.html?view=stability")
        self.assertEqual(response.status_code, 200)
        self.assertIn("中转站稳定性观察", response.text)
        self.assertIn("近 7 天抽样观察", response.text)
        self.assertIn("北京时间", response.text)
        self.assertIn("暂无样本", response.text)
