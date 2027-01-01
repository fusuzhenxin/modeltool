import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch
from uuid import uuid4

from fastapi.testclient import TestClient
from backend.app import create_app
from backend.core import digest, now
from backend.members import COOKIE


class UsageTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.app = create_app(temp.name)
        origin = "http://127.0.0.1"
        self.client = TestClient(self.app, base_url=origin, headers={"Origin": origin})
        self.admin = TestClient(self.app, base_url=origin)
        self.addCleanup(self.client.close)
        self.addCleanup(self.admin.close)
        setup = self.admin.post("/api/auth/setup", json={"username": "usage-admin", "password": "local-stats-fixture",
            "token": (self.app.state.db.directory / "setup.token").read_text()})
        self.assertEqual(setup.status_code, 200)
        self.event = dict(run=str(uuid4()), browser=str(uuid4()), kind="trace_manual", source="juejin", article="fingerprint")

    def send(self, **changes):
        return self.client.post("/api/public/test-usage/start", json={**self.event, **changes}).status_code

    def detail(self, **params):
        return self.admin.get("/api/admin/test-usage", params=params).json()

    def test_outcome_owner_resumed_run_and_admin_queues(self):
        url = "/api/public/test-usage/finish"
        data = {key: self.event[key] for key in ("browser", "run")}
        self.assertEqual(self.send(), 200)
        self.assertEqual(self.client.post(url, json=dict(data, outcome="other")).status_code, 422)
        self.assertEqual(self.client.post(url, json=dict(data, outcome="failed"),
                         headers={"Origin": "https://example.org"}).status_code, 403)
        self.client.post(url, json=dict(data, outcome="success", browser=str(uuid4())))
        self.assertEqual(sum(self.detail()["outcomes"].values()), 0)
        self.client.post(url, json=dict(data, outcome="failed"))
        self.assertEqual(self.detail()["outcomes"]["failed"], 1)
        for outcome in ("success", "success", "failed"):
            self.assertEqual(self.client.post(url, json=dict(data, outcome=outcome)).status_code, 200)
        for outcome in ("cancelled", "failed", None):
            run = str(uuid4())
            self.send(run=run)
            if outcome:
                self.client.post(url, json=dict(data, run=run, outcome=outcome))
        detail = self.detail()
        self.assertEqual(detail["outcomes"], {"success": 1, "failed": 1, "cancelled": 1})
        self.assertEqual(detail["overall"]["runs"], 4)
        self.assertEqual(self.client.get("/api/admin/test-usage/queues").status_code, 401)
        self.assertEqual(set(self.admin.get("/api/admin/test-usage/queues").json()), {"general", "cycling"})

    def test_concurrent_delivery_and_day_boundary(self):
        with patch("backend.test_usage.now", return_value=1797263999):  # 23:59:59 Beijing
            with ThreadPoolExecutor(3) as pool:
                self.assertEqual(list(pool.map(lambda _: self.send(), range(3))), [200]*3)
            self.assertEqual(self.send(run=str(uuid4()), kind="claude"), 200)
            before = self.detail()
            self.assertEqual(before["overall"], {"runs": 2, "people": 1})
            self.assertEqual(sum(k["people"] for k in before["kinds"]), 2)
            self.assertEqual(before["sources"][0]["article"], "fingerprint")
            self.assertEqual(self.admin.get("/api/admin/test-usage/fingerprint").json(), {"total": 1, "today_runs": 1})
        with patch("backend.test_usage.now", return_value=1797264000):
            self.assertEqual(self.send(), 200)
            self.client.post("/api/public/test-usage/finish", json=dict(run=self.event["run"],
                             browser=self.event["browser"], outcome="success"))
            self.assertEqual(self.detail(day=before["day"])["outcomes"]["success"], 1)
            self.assertEqual(self.detail()["outcomes"]["success"], 0)
            self.assertEqual(self.detail()["today_runs"], 0)
            self.assertEqual(self.admin.get("/api/admin/test-usage/fingerprint").json(), {"total": 1, "today_runs": 0})
            self.assertEqual(self.send(run=str(uuid4()), kind="trace_api"), 200)
            self.assertEqual(self.admin.get("/api/admin/test-usage/fingerprint").json(), {"total": 2, "today_runs": 1})
            after = self.detail(day=before["day"])
            self.assertNotEqual(after["today"], before["day"])
            self.assertEqual((after["today_runs"], after["total"], after["overall"]["runs"]), (1, 3, 2))

    def test_admin_api_totals_exclude_manual_and_environment_checks(self):
        for kind in ("trace_api", "trace_manual", "claude", "relay", "pelican"):
            run = str(uuid4())
            self.assertEqual(self.send(kind=kind, run=run), 200)
            self.assertEqual(self.send(kind=kind, run=run), 200)
        detail = self.detail()
        self.assertEqual((detail["day_api_runs"], detail["api_total"]), (3, 3))
        self.assertEqual(detail["overall"]["runs"], 5)

    def test_public_scope_and_authenticated_identity(self):
        self.assertEqual(self.client.get("/api/admin/test-usage").status_code, 401)
        self.assertEqual(self.send(kind="background_job"), 422)
        self.assertEqual(self.client.post("/api/public/test-usage/start", json=self.event,
            headers={"Origin": "https://example.org"}).status_code, 403)
        self.assertEqual(self.send(), 200)
        token = str(uuid4())
        with self.app.state.db.connect(write=True) as con:
            con.execute("INSERT INTO member_accounts(id,email,name,created,last_login) VALUES(?,?,?,?,?)",
                        ("m1","test@example.invalid","fixture",now(),now()))
            con.execute("INSERT INTO member_sessions VALUES(?,?,?,?)", (digest(token),"m1","csrf",now()+3600))
        self.client.cookies.set(COOKIE,token)
        self.assertEqual(self.send(run=str(uuid4())), 200)
        self.assertEqual(self.send(run=str(uuid4()),browser=str(uuid4())), 200)
        self.assertEqual(self.detail()["overall"], {"runs": 3, "people": 1})
        self.assertEqual(self.client.get("/api/admin/test-usage/fingerprint").status_code, 401)
        for suffix in ("", "/fingerprint", "/api-totals"):
            self.assertEqual(self.client.get("/api/public/test-usage" + suffix).status_code, 404)
