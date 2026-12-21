import json
import sqlite3
import tempfile
import unittest
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient
from backend import trace_shares
from backend.app import create_app

ORIGIN = "http://127.0.0.1"
STATS = "/api/admin/share-stats"
EVENT = "/api/public/share-stats"
REPORT = {"kind": "trace", "result": {"method": "manual", "prediction": "gpt-6-astra",
          "claimed": "gemini-helium", "diagnostics": [], "results": []}}


class SharingAnalytics(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)
        app = create_app(self.folder)
        self.client = TestClient(app, base_url=ORIGIN)
        self.admin = TestClient(app, base_url=ORIGIN)
        self.addCleanup(self.client.close)
        self.addCleanup(self.admin.close)
        response = self.admin.post("/api/auth/setup", json={"username": "stats_admin",
            "password": "stats-admin-testing-only", "token": (self.folder / "setup.token").read_text()})
        self.assertEqual(response.status_code, 200)

    def read(self, **params):
        response = self.admin.get(STATS, params=params)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def send(self, metric, kind="trace", **fields):
        return self.client.post(EVENT, json=dict(kind=kind, metric=metric, **fields), headers={"Origin": ORIGIN})

    def create(self, report=REPORT):
        response = self.client.post("/api/trace-shares", json=report)
        self.assertEqual(response.status_code, 200)
        return response.json()["code"]

    def test_access_and_validation(self):
        self.assertEqual(self.client.get(STATS).status_code, 401)
        for query in ("?days=0", "?days=91", "?kind=other"):
            self.assertEqual(self.admin.get(STATS + query).status_code, 422)
        for file in ("share-stats.js", "share-stats.css"):
            self.assertEqual(self.client.get("/admin/" + file).status_code, 200)
        for origin in ("", "https://elsewhere.example"):
            self.assertEqual(self.client.post(EVENT, json={"kind":"report","metric":"copy"},
                             headers={"Origin": origin}).status_code, 403)
        for bad in (self.send("short"), self.send("copy"), self.send("poster", code="A"*14),
                    self.send("poster", "network", api_key="private"), self.send("copy", "report", model="not-a-preset"),
                    self.send("qr_view", "trend"), self.send("copy", "report", raw="a"*600)):
            self.assertIn(bad.status_code, (413, 422))
        self.assertFalse(any(self.read()["total"].values()))

    def test_active_links_views_and_actions_are_independent(self):
        code = self.create()
        path = "/s/" + code
        for metric in ("copy", "copy", "poster", "download"):
            self.assertEqual(self.send(metric, code=code).status_code, 200)
        self.assertEqual(self.send("poster", "trend", code=code).status_code, 422)
        self.assertEqual(self.send("copy", code=code, model="gpt-6-astra").status_code, 422)
        for suffix in ("", "?qr=1", "?qr=1"):
            self.assertEqual(self.client.get(path + suffix).status_code, 200)
        for headers in ({"Sec-Purpose":"prefetch"}, {"User-Agent":"Twitterbot/1.0"}, {"Sec-Fetch-Dest":"image"}):
            self.assertEqual(self.client.get(path, headers=headers).status_code, 200)
        self.assertEqual(self.client.get("/s/" + "a"*14).status_code, 404)
        data = self.read()
        self.assertEqual(data["today"], dict(copy=2, poster=1, download=1, short=1, link_view=1, qr_view=2))
        self.assertEqual(data["ranking"], [{"model":"gemini-helium","copy":2,"poster":1}])
        self.assertEqual(data["storage"]["active"], 1)
        self.assertGreater(data["storage"]["bytes"], 0)
        self.assertNotIn(code, json.dumps(data))
        self.assertNotIn("prediction", json.dumps(data))
        self.assertFalse(any(self.read(kind="report")["total"].values()))

    def test_rank_deduplicates_trend_models_and_does_not_keep_custom_ids(self):
        points = [{"at": "2026-12-01", "claimed": model, "score": None, "changed": False, "series": 0}
                  for model in ("gemini-helium","gemini-helium","gpt-6-astra","my-private-station")]
        code = self.create({"kind":"trend","points":points})
        self.assertEqual(self.send("poster", "trend", code=code).status_code, 200)
        self.assertEqual(self.send("copy", "report", model="gemini-helium").status_code, 200)
        self.assertEqual(self.send("copy", "network").status_code, 200)
        self.assertEqual(self.send("poster", "trace").status_code, 200)
        self.assertEqual(self.send("download", "trace").status_code, 200)
        data = self.read(kind="trend")
        self.assertEqual(data["total"]["poster"], 1)
        self.assertEqual(data["total"]["copy"], 0)
        self.assertEqual([r["poster"] for r in data["ranking"]], [1,1])
        self.assertEqual(self.read()["ranking"][0], {"model":"gemini-helium","poster":1,"copy":1})
        with closing(sqlite3.connect(self.folder / "trace-shares.sqlite3")) as con:
            self.assertNotIn("my-private-station", str(con.execute("SELECT * FROM share_daily").fetchall()))

    def test_backfill_once_before_expiry_and_beijing_midnight(self):
        midnight = int(datetime(2026, 12, 19, 16, tzinfo=timezone.utc).timestamp())
        with closing(sqlite3.connect(self.folder / "trace-shares.sqlite3")) as con, con:
            con.execute("CREATE TABLE snapshots(code TEXT PRIMARY KEY, created INTEGER, payload TEXT)")
            con.execute("INSERT INTO snapshots VALUES(?,?,?)", ("b"*14, midnight-2, json.dumps(REPORT)))
        # Patch the share module only so the admin session clock keeps running normally.
        with patch.object(trace_shares, "time") as clock:
            clock.time.return_value = midnight - 1
            code = self.create()
            self.send("copy", code=code)
            clock.time.return_value = midnight
            self.send("poster", code=code)
            for days in (7,30,90):
                data = self.read(days=days)
                self.assertEqual(len(data["trend"]), days)
                self.assertEqual(data["trend"][-1]["day"], "2026-12-20")
                self.assertEqual(data["yesterday"]["short"], 2)
                self.assertEqual(data["yesterday"]["copy"], 1)
                self.assertEqual(data["today"]["poster"], 1)
            clock.time.return_value = midnight - 1 + 31 * 86400
            data = self.read(days=90)
            self.assertEqual(data["storage"]["lifetime_days"], 365)
            self.assertEqual(data["storage"]["active"], 2)
            self.assertEqual(data["ranking"][0]["copy"], 1)
            clock.time.return_value = midnight - 1 + 365 * 86400
            self.assertEqual(self.client.get("/s/"+code+"?qr=1").status_code, 404)
            self.assertEqual(self.send("copy", code=code).status_code, 422)
            self.assertEqual(self.read()["storage"]["active"], 0)
            self.create()
            data = self.read()
            self.assertEqual(data["storage"]["active"], 1)
            self.assertEqual(data["total"]["short"], 3)
            self.assertEqual(data["total"]["qr_view"], 0)
            self.assertEqual(data["total"]["copy"], 1)
            self.assertFalse(data["ranking"])
            self.assertFalse(self.read(days=90)["ranking"])
