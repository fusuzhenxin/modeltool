"""Exercise the browser routes with a gated HTTP upstream on loopback."""
import asyncio
import json
import tempfile
import unittest
from unittest.mock import patch

import httpx

from backend.app import create_app
from chat_stream import CYCLING, GENERAL


class ForwardQueues(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.arrivals = asyncio.Queue()
        self.gates = {}
        server = await asyncio.start_server(self.upstream, "127.0.0.1", 0, backlog=64)
        self.addCleanup(server.close)
        self.url = "http://fixture.invalid:%d/v1" % server.sockets[0].getsockname()[1]
        self.enterContext(patch("backend.proxy.resolve_public", return_value="127.0.0.1"))
        app = create_app(self.enterContext(tempfile.TemporaryDirectory()))
        self.app = app
        self.tasks = []

    async def asyncTearDown(self):
        for gate in self.gates.values():
            gate.set()
        await asyncio.wait_for(asyncio.gather(*self.tasks, return_exceptions=True), 6)
        for lane in (CYCLING, GENERAL):
            self.assertEqual((lane.active, lane.waiting_bytes, lane.waiting), (0, 0, []))

    async def upstream(self, reader, writer):
        head = await reader.readuntil(b"\r\n\r\n")
        length = next(int(line.split(b":")[1]) for line in head.lower().splitlines()
                      if line.startswith(b"content-length:"))
        data = json.loads(await reader.readexactly(length))
        name = data["model"]
        self.arrivals.put_nowait(name)
        await self.gates[name].wait()
        result = b'{"choices":[{"message":{"content":"ok"}}]}'
        status = b"429 Busy" if name.startswith("bad") else b"200 OK"
        if name.startswith("embedded"):
            result = b'{"id":"fixture","error":{"message":"unavailable"}}'
        writer.write(b"HTTP/1.1 %s\r\nContent-Length: %d\r\nConnection: close\r\n\r\n" % (status, len(result)) + result)
        await writer.drain()
        writer.close()

    def post(self, name, *, stream=False, probe=False, notify=False, guest=None):
        self.gates[name] = asyncio.Event()
        cycling = name.startswith("bike")
        body = {"baseUrl": self.url, "apiKey": "fixture", "payload": {"model": name},
                "streamResponse": stream or cycling, "queueEvents": notify}
        if cycling:
            body["testKind"] = "pelican"
        ip = "192.0.2.%d" % (guest if guest is not None else len(self.gates))
        async def submit():
            transport = httpx.ASGITransport(app=self.app, client=(ip, 1000))
            async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1") as client:
                return await client.post("/api/probe" if probe else "/api/chat", json=body)
        task = asyncio.create_task(submit())
        self.tasks.append(task)
        return task

    async def arrivals_for(self, names):
        actual = [await asyncio.wait_for(self.arrivals.get(), 5) for _ in names]
        self.assertCountEqual(actual, names)

    async def wait_queued(self, lane, count):
        async with asyncio.timeout(4):
            while len(lane.waiting) != count:
                await asyncio.sleep(.01)

    async def test_user_limit_does_not_block_another_guest(self):
        for name in ("bike1", "bike2"):
            self.post(name, guest=1)
        await self.arrivals_for(["bike1", "bike2"])
        self.post("bike3", guest=1)
        await self.wait_queued(CYCLING, 1)
        self.post("bike4", guest=2)
        await self.arrivals_for(["bike4"])
        self.assertEqual(CYCLING.snapshot()["people"], 1)
        self.gates["bike1"].set()
        await self.arrivals_for(["bike3"])

    async def test_upstream_rejections_do_not_train_estimates(self):
        before = {key:list(values) for key, values in GENERAL.durations.items() if values}
        for name in ("bad-chat", "bad-stream", "bad-probe", "embedded-chat", "embedded-stream", "embedded-probe"):
            task = self.post(name, stream=name.endswith("stream"), probe=name.endswith("probe"))
            await self.arrivals_for([name])
            self.gates[name].set()
            res = await task
            self.assertNotIn("site_queue", res.text)
            self.assertIn("429" if name.startswith("bad") else "unavailable", str(res.status_code) + res.text)
        self.assertEqual(before, {key:list(values) for key, values in GENERAL.durations.items() if values})

    async def test_queue_full_identified_before_upstream(self):
        with patch.object(GENERAL, "limit", 1), patch.object(GENERAL, "max_waiting", 0):
            self.post("block")
            await self.arrivals_for(["block"])
            for name, notify in (("queued", True), ("legacy", False)):
                res = await self.post(name, notify=notify, probe=True)
                if notify:
                    self.assertIn("site_queue", res.text)
                else:
                    self.assertEqual(res.headers["x-modeltool-queue"], "busy")
            self.assertTrue(self.arrivals.empty())

    async def test_saturated_cycling_does_not_block_chat_or_probe_and_queues_are_fifo(self):
        bikes = ["bike%d" % i for i in range(8)]
        for name in bikes:
            self.post(name)
        await self.arrivals_for(bikes)
        ninth = self.post("bike8")
        await self.wait_queued(CYCLING, 1)
        self.post("bike9")
        await self.wait_queued(CYCLING, 2)
        others = ["normal%d" % i for i in range(32)]
        for i, name in enumerate(others):
            self.post(name, stream=i == 0, probe=i == 1)
        await self.arrivals_for(others)
        self.post("probe", probe=True)
        await self.wait_queued(GENERAL, 1)
        self.assertTrue(self.arrivals.empty())
        self.gates["bike0"].set()
        await self.arrivals_for(["bike8"])
        self.gates["normal1"].set()
        await self.arrivals_for(["probe"])
        self.gates["bike8"].set()
        await self.arrivals_for(["bike9"])
        for gate in self.gates.values():
            gate.set()
        results = await asyncio.wait_for(asyncio.gather(*self.tasks), 6)
        for response in results:
            self.assertEqual(response.status_code, 200)
            self.assertIn("ok", response.text)
        self.assertNotIn('"position"', ninth.result().text)

    async def test_slow_waiter_sees_estimate_before_regular_json_reply(self):
        with patch.object(GENERAL, "limit", 1), patch("chat_stream.QUEUE_NOTICE", .05):
            GENERAL.durations["chat"].extend([27, 30, 32])
            self.post("block")
            await self.arrivals_for(["block"])
            waiting = self.post("waiter", notify=True)
            await self.wait_queued(GENERAL, 1)
            await asyncio.sleep(.25)
            self.gates["block"].set()
            await self.arrivals_for(["waiter"])
            self.gates["waiter"].set()
            response = await asyncio.wait_for(waiting, 2)
            events = [json.loads(line[6:]) for line in response.text.splitlines() if line.startswith("data: ")]
            self.assertEqual([e["type"] for e in events], ["queue", "queue", "status", "chunk", "end"])
            self.assertEqual([e["position"] for e in events[:2]], [1, 0])
            self.assertGreater(events[0]["runSeconds"], 0)
            self.assertGreater(events[0]["waitSeconds"], 0)
            self.assertIn("ok", events[3]["text"])

    async def test_cancelled_waiters_never_reach_upstream(self):
        with patch.object(CYCLING, "limit", 1), patch.object(GENERAL, "limit", 1):
            self.post("bike0")
            self.post("normal")
            await self.arrivals_for(["bike0", "normal"])
            for name, lane in (("bike1", CYCLING), ("cancel", GENERAL)):
                task = self.post(name)
                await self.wait_queued(lane, 1)
                task.cancel()
                with self.assertRaises(asyncio.CancelledError):
                    await task
                await self.wait_queued(lane, 0)
            self.post("bike2")
            self.post("next")
            self.gates["bike0"].set()
            self.gates["normal"].set()
            await self.arrivals_for(["bike2", "next"])
