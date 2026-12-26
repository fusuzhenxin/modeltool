"""Verify that the production static router serves the pinned public detector, not private paths."""
import hashlib
from contextlib import closing
import json
import sqlite3
from pathlib import Path
import tempfile
import unittest

from fastapi.testclient import TestClient
from backend.app import create_app
from backend.report_quality import TRACE_SQL, fingerprint

ROOT = Path(__file__).resolve().parents[1]


class LMFingerprintAssetsTests(unittest.TestCase):
    def test_detector_metadata_and_notices_are_public_and_consistent(self):
        with tempfile.TemporaryDirectory() as temp, TestClient(create_app(temp), base_url="http://127.0.0.1") as client:
            metadata = client.get("/data/lm-fingerprint-bank.json").json()
            self.assertEqual(len(metadata["models"]), 90)
            self.assertEqual(len([model for model in metadata["models"] if model["family"] == "gemini"]), 12)
            self.assertEqual(sum(model["response_count"] for model in metadata["models"]), 4285)
            deepseek = next(model for model in metadata["models"] if model["id"] == "deepseek-v4.1-flash-1214")
            self.assertEqual((deepseek["family"], deepseek["response_count"]), ("deepseek", 36))
            response = client.get("/" + metadata["detector_file"])
            self.assertEqual(response.status_code, 200)
            self.assertEqual(hashlib.sha256(response.content).hexdigest(), metadata["detector_sha256"])
            notice = client.get("/vendor/lm-detector/NOTICE.txt")
            self.assertEqual(notice.status_code, 200)
            self.assertIn("MIT License", notice.text)
            self.assertIn("ModelTrace", notice.text)
            for path in ("/backend/app.py", "/vendor/lm-detector/UPSTREAM.json", "/data/missing.bin"):
                self.assertEqual(client.get(path).status_code, 404)
            html = client.get("/trace.html").text
            self.assertIn("lm-fingerprint-core.js", html)
            self.assertIn("90 个参考模型", html)
            self.assertIn("2026-12-19", html)

    def test_vendored_sources_match_pinned_manifest(self):
        manifest = json.loads((ROOT / "vendor/lm-detector/UPSTREAM.json").read_text(encoding="utf-8"))
        for name, digest in manifest["files"].items():
            if name.startswith("data/"):
                continue
            self.assertEqual(hashlib.sha256((ROOT / "vendor/lm-detector" / name).read_bytes()).hexdigest(), digest, name)

    def test_public_sql_projection_preserves_candidate_display_and_closed_set_scope(self):
        section = {"kind": "trace", "engine": "lm-detector-v2", "decision": "ranking", "claimed": "gpt-4o",
                   "known": True, "prediction": "gpt-4o", "probability": .999, "runner_up": .001,
                   "method": "api", "used_outputs": 3, "probability_scope": "reference-closed-set"}
        with closing(sqlite3.connect(":memory:")) as con:
            projected = con.execute("SELECT " + TRACE_SQL + " FROM (SELECT ? AS data) e",
                                    (json.dumps({"result": {"sections": [section]}}),)).fetchone()[0]
        result = fingerprint(json.loads(projected))
        self.assertEqual(result["status"], "consistent")
        self.assertEqual(result["reason"], "candidate_match")
