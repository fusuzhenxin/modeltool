import json
import unittest
from unittest.mock import patch

from scripts import modeltool_monitor as monitor


class MonitorTests(unittest.TestCase):
    def test_blip_and_flapping_do_not_repeat_alerts(self):
        state = {}
        for i, failed in enumerate([1, 1, 0, 1, 1, 1, 1, 0, 1, 0, 0, 0]):
            monitor.check(state, i * 30, "网站", "503" if failed else "")
            self.assertEqual(len(state.get("pending", [])), int(i >= 5) + int(i >= 10))
        self.assertIn("3 分 0 秒", state["pending"][1])
        self.assertFalse(state["issues"])

    def test_reboot_and_monitor_gap(self):
        state = {}
        for now, boot in [(0, "a"), (30, "a"), (70, "b"), (100, "b"), (500, "b")]:
            monitor.tick(state, now, boot)
        self.assertEqual(len(state["pending"]), 2)
        self.assertIn("重启", state["pending"][0])
        self.assertIn("恢复运行", state["pending"][1])

    @patch.object(monitor, "send", side_effect=[TimeoutError, None])
    def test_offline_retry_survives_restart(self, send):
        state = {"web": "连接中断"}
        monitor.record(state, 0, "告警", "连接中断")
        monitor.deliver(state, 0)
        state = json.loads(json.dumps(state))
        monitor.deliver(state, 15)
        self.assertEqual(send.call_count, 1)
        monitor.record(state, 60, "恢复", "恢复访问")
        monitor.deliver(state, 60)
        monitor.deliver(state, 120)
        self.assertEqual(send.call_count, 2)
        self.assertIn("连接中断", send.call_args.args[2])
        self.assertIn("恢复访问", send.call_args.args[2])
        self.assertFalse(state["pending"])

    @patch.object(monitor.subprocess, "check_output", side_effect=[
        "Memory cgroup out of memory: Kill process 11217\nKilled process 27512 (python)", ""])
    def test_kernel_detects_oom_once(self, read):
        state = {}
        for now in (100, 130, 160):
            monitor.kernel(state, now)
        self.assertEqual(len(state["pending"]), 1)
        self.assertIn("1 个进程", state["pending"][0])
        self.assertIn("@130", read.call_args.args[0])

    def test_quick_restart(self):
        state = {}
        for value in [11, 11, 22, 22]:
            raw = "\n\n".join(
                f"Id={unit}\nActiveState=active\nSubState=running\nExecMainStartTimestampMonotonic={start}"
                for unit, start in zip(monitor.UNITS, (value, 20)))
            monitor.services(state, 100, raw)
        self.assertEqual(len(state["pending"]), 1)
        self.assertIn("Web", state["pending"][0])
