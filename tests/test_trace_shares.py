import hashlib
import json
import tempfile
import unittest
from contextlib import closing
from unittest.mock import patch

from fastapi.testclient import TestClient

from backend.app import create_app
from backend import trace_shares


class TraceSharesTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.app = create_app(folder.name)
        self.client = TestClient(self.app, base_url="http://127.0.0.1")
        self.addCleanup(self.client.close)
        self.report = {"kind": "trace", "result": {
            "at": "2026-12-19 12:00", "claimed": "gemini-helium", "method": "manual",
            "prediction": "gemini-helium", "probability": .9, "engine": "lm-detector-v2",
            "diagnostics": [{"index": 0, "parsed_numbers": 312, "accepted": True}],
            "results": [{"display_name": "Gemini Helium", "probability": .9}]}}
        self.point = {"at": "2026-12-19 12:00", "claimed": "gemini-helium", "series": 1,
                      "score": None, "changed": False}

    def test_each_cached_client_gets_matching_bank_and_detector(self):
        for version, prefix, count in [
            ("20261217-f9fd532", "4297e129e76b", 85),
            ("20261219-helium", "6f3c24bc8493", 86),
            ("20261219-rerank2", "b02a3f0ab6df", 86),
            ("20261221-32eb2a4", "ba584f488fcd", 90),
        ]:
            with self.subTest(version=version):
                bank = self.client.get("/data/lm-fingerprint-bank.json?v=" + version).json()
                self.assertEqual(len(bank["models"]), count)
                self.assertEqual(bank["detector_sha256"][:12], prefix)
                binary = self.client.get("/" + bank["detector_file"] + "?v=" + prefix)
                self.assertEqual(hashlib.sha256(binary.content).hexdigest(), bank["detector_sha256"])

    def test_share_is_readable_without_browser_storage_and_expires(self):
        created = self.client.post("/api/trace-shares", json=self.report)
        self.assertEqual(created.status_code, 200)
        code = created.json()["code"]
        self.assertRegex(code, r"^[a-zA-Z0-9_-]{14}$")
        with closing(TestClient(self.app, base_url="http://127.0.0.1")) as other:
            page = other.get("/s/" + code)
        self.assertEqual(page.status_code, 200)
        self.assertIn("noindex", page.headers["x-robots-tag"])
        self.assertIn('id="trace-snapshot"', page.text)
        self.assertIn("Gemini Helium", page.text)
        self.assertNotIn("js/privacy.js", page.text)
        with patch.object(trace_shares, "time") as clock:
            clock.time.return_value = created.json()["expires"]
            self.assertEqual(self.client.get("/s/" + code).status_code, 404)

    def test_report_and_trend_expire_exactly_365_days_after_creation(self):
        start = 1797696000
        expiry = start + 365 * 86400
        with patch.object(trace_shares, "time") as clock:
            clock.time.return_value = start
            paths = []
            for payload in (self.report, {"kind": "trend", "points": [self.point]}):
                created = self.client.post("/api/trace-shares", json=payload).json()
                self.assertEqual(created["expires"], expiry)
                paths.extend("/s/" + created["code"] + suffix for suffix in ("", "?qr=1"))
            clock.time.return_value = start + 31 * 86400
            self.assertEqual(self.client.post("/api/trace-shares", json=self.report).status_code, 200)
            for ts, status in ((clock.time.return_value, 200), (expiry - 1, 200), (expiry, 404)):
                clock.time.return_value = ts
                for path in paths:
                    self.assertEqual(self.client.get(path).status_code, status)

    def test_trend_distinguishes_zero_and_missing_and_escapes_html(self):
        payload = {"kind": "trend", "points": [self.point, dict(self.point, score=0, claimed="</script><b>demo</b>")]}
        code = self.client.post("/api/trace-shares", json=payload).json()["code"]
        html = self.client.get("/s/" + code).text
        self.assertNotIn("</script><b>demo", html)
        self.assertEqual(json.loads(html.split('id="trace-snapshot">')[1].split("</script>")[0]), payload)

    def test_reject_private_fields_and_invalid_payloads(self):
        for extra in [{"apiKey": "private"}, {"raw": "answer"}, {"relay_host": "example.org"},
                      {"claimed": "sk-examplekey123456"}, {"results": [{"prompt": "raw"}]},
                      {"diagnostics": [{"index": "<script>"}]}]:
            payload = {"kind": "trace", "result": {**self.report["result"], **extra}}
            self.assertEqual(self.client.post("/api/trace-shares", json=payload).status_code, 422)
        for points in [[], [self.point] * 51, [dict(self.point, score=1.1)], [dict(self.point, series=-2)]]:
            self.assertEqual(self.client.post("/api/trace-shares", json={"kind": "trend", "points": points}).status_code, 422)
        self.assertEqual(self.client.post("/api/trace-shares", json=self.report,
                                          headers={"origin": "https://elsewhere.example"}).status_code, 403)
        self.assertEqual(self.client.get("/s/unknown").status_code, 404)
