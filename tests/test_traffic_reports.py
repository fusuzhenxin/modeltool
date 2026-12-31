import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from threading import Event
from unittest.mock import patch

from backend import ad_analytics, station_traffic, traffic_reports
from backend.app import create_app
from backend.core import Database, TZ, now


class TrafficReportTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.db = create_app(directory.name).state.db
        self.writer = Database(directory.name)
        self.today = datetime.now(TZ).date()
        self.past = self.today - timedelta(days=365)
        with self.writer.connect(write=True) as con:
            con.execute("UPDATE ad_traffic_meta SET started=?", (now() - 367 * 86400,))

    def record(self, day, view, visitor, entity="a", traffic="clean", kind="impression"):
        with self.writer.connect(write=True) as con:
            con.execute("INSERT INTO ad_traffic VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                        (now(), str(day), entity, entity, "hero", "/trace.html",
                         "click" if kind == "outbound" else kind, visitor, view, traffic, "test"))
            con.execute("INSERT INTO station_traffic VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
                        (now(), str(day), entity, entity, "test.example", "daily_card",
                         "daily", kind, visitor, view, traffic, "test"))

    def test_visitor_is_counted_once_across_days_classes_and_entities(self):
        self.record(self.past, "1", "u1")
        self.record(self.past, "2", "u2")
        self.record(self.today, "3", "u1")
        self.record(self.today, "4", "u1", "b", "automated")
        self.record(self.today, "5", "u1", kind="outbound")
        self.record(self.past, "6", "u1", kind="outbound")
        self.record(self.today, "7", "u3", kind="outbound")
        self.record(self.today, "8", "u1")
        ads = ad_analytics.report(self.db, self.past, self.today, traffic="all")
        stations = station_traffic.report(self.db, self.past, self.today, traffic="all")
        self.assertEqual(ads["summary"]["visitors"], 3)
        self.assertEqual(ads["summary"]["impressions"], 5)
        self.assertEqual(ads["details"][0]["visitors"], 3)
        self.assertEqual(stations["summary"]["visitors"], 2)
        self.assertEqual(stations["summary"]["outbound_visitors"], 2)
        self.assertEqual(stations["trend"][-1]["visitors"], 1)
        self.assertEqual(stations["trend"][0]["outbound_visitors"], 1)
        for data in (ads, stations):
            self.assertEqual(len(data["trend"]), 366)
            self.assertEqual(data["trend"][0]["visitors"], 2)
            self.assertEqual(data["classes"]["automated"]["visitors"], 1)

    def test_history_ignores_unrelated_writes_but_includes_late_arrivals(self):
        self.record(self.past, "1", "u1")
        for module, filters in ((ad_analytics, {"ad_id": "a"}), (station_traffic, {"station_id": "a"})):
            def read():
                return module.report(self.db, self.past, self.past, **filters)

            with self.subTest(module=module.__name__), patch.object(
                module, "_compute_report", wraps=module._compute_report
            ) as compute:
                before = read()
                self.record(self.today, module.__name__ + "-today", "u2")
                self.record(self.past, module.__name__, "u3", "b")
                self.assertEqual(read()["summary"], before["summary"])
                self.assertEqual(compute.call_count, 1)
                self.record(self.past, module.__name__, "u4")
                self.assertEqual(read()["summary"]["impressions"], before["summary"]["impressions"] + 1)
                self.assertEqual(compute.call_count, 2)

    def test_live_cache_observes_changed_sponsor_scope_and_renames(self):
        self.record(self.today, "1", "u1")
        self.record(self.today, "2", "u2", "b")
        with self.db.connect(write=True) as con:
            con.execute("INSERT INTO sponsor_accounts VALUES('p','owner','owner','unused',1,1,1,NULL)")
            con.execute("INSERT INTO sponsor_ads VALUES('a','p')")

        def read():
            return ad_analytics.report(self.db, self.today, self.today, sponsor_id="p")

        with patch.object(traffic_reports, "_LARGE_EVENTS", 1), patch.object(traffic_reports, "time") as clock:
            clock.monotonic.return_value = 60
            self.assertEqual(read()["summary"]["impressions"], 1)
            self.record(self.today, "3", "u3")
            self.writer.save("ads", "a", {"title": "renamed", "name": "private", "placement": "hero"})
            cached = read()
            self.assertEqual(cached["summary"]["impressions"], 1)
            self.assertEqual(cached["ads"][0]["name"], "renamed")
            clock.monotonic.return_value = 64
            self.assertEqual(read()["summary"]["impressions"], 2)
            with self.writer.connect(write=True) as con:
                con.execute("UPDATE sponsor_ads SET ad_id='b' WHERE account_id='p'")
            current = read()
            self.assertEqual([r["ad_id"] for r in current["details"]], ["b"])
            self.assertEqual(current["summary"]["impressions"], 1)
            with self.writer.connect(write=True) as con:
                con.execute("UPDATE sponsor_accounts SET enabled=0 WHERE id='p'")
            self.assertEqual(read()["ads"], [])

    def test_large_reports_share_limit_without_blocking_small_reads_or_writes(self):
        self.record(self.today, "1", "u1")
        entered, release, station_started = Event(), Event(), Event()
        original = ad_analytics._compute_report

        def slow_ad(*args):
            entered.set()
            self.assertTrue(release.wait(5))
            return original(*args)

        def station():
            station_started.set()
            return station_traffic.report(self.db)

        with patch.object(traffic_reports, "_LARGE_EVENTS", 1), patch.object(
            ad_analytics, "_compute_report", side_effect=slow_ad
        ), ThreadPoolExecutor(2) as pool:
            first = pool.submit(ad_analytics.report, self.db, None, None)
            try:
                self.assertTrue(entered.wait(3))
                second = pool.submit(station)
                self.assertTrue(station_started.wait(2))
                self.record(self.today, "2", "u2")
                self.assertEqual(station_traffic.report(self.db, self.past, self.past)["summary"]["visitors"], 0)
                self.assertFalse(second.done())
            finally:
                release.set()
            self.assertEqual(first.result()["summary"]["visitors"], 1)
            self.assertIn(second.result()["summary"]["visitors"], (1, 2))
