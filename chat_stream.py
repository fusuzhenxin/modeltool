"""Bounded live chat transport shared by the local and operations servers."""
import codecs
import http.client
import json
import queue
import socket
import threading
import time
from collections import defaultdict, deque
from statistics import median
from contextlib import contextmanager
from urllib.parse import urlsplit

LONG_TIMEOUT = 30 * 60
MAX_RESPONSE = 5 * 1024 * 1024
HEARTBEAT = 5
STREAM_HEADERS = {"Cache-Control": "no-store, no-transform", "X-Accel-Buffering": "no", "X-ModelTool-Stream": "1"}


def frame(value):
    return ("data: " + json.dumps(value, ensure_ascii=True) + "\n\n").encode()


class QueueBusy(Exception):
    pass


class Ticket:
    def __init__(self, lane, owner, size, profile):
        self.lane, self.owner = lane, owner
        self.size, self.profile = size, profile
        self.started = None
        self.success = False

    def __call__(self):
        with self.lane.lock:
            return 0 if self.started is not None else self.lane.waiting.index(self) + 1


class ForwardLane:
    """Admit the earliest eligible request without blocking unrelated users."""
    def __init__(self, limit, max_waiting, per_user):
        self.limit, self.max_waiting, self.per_user = limit, max_waiting, per_user
        self.lock = threading.Lock()
        self.running = set()
        self.durations = defaultdict(lambda: deque(maxlen=48))
        self.waiting = []
        self.waiting_bytes = 0
        self.peak = self.peak_waiting = 0

    @property
    def active(self):
        return len(self.running)

    def snapshot(self):
        with self.lock:
            return dict(active=self.active, limit=self.limit, waiting=len(self.waiting),
                        people=len({t.owner for t in self.waiting}), peak=self.peak,
                        peak_waiting=self.peak_waiting, per_user=self.per_user)

    def _available(self, owner):
        return self.active < self.limit and sum(t.owner == owner for t in self.running) < self.per_user

    def needs_queue(self, owner):
        with self.lock:
            return not self._available(owner)

    def _start(self, ticket):
        ticket.started = time.monotonic()
        self.running.add(ticket)
        self.peak = max(self.peak, self.active)

    def estimate(self, ticket):
        with self.lock:
            samples = self.durations[ticket.profile]
            if len(samples) < 3 or ticket not in self.waiting:
                return {}
            typical = median(samples)
            now = time.monotonic()
            spans = {k: median(v) for k, v in self.durations.items() if v}
            available = [0.] * (self.limit - self.active)
            by_user = defaultdict(list)
            for active in self.running:
                span = spans.get(active.profile, typical)
                left = max(span * .25, span - (now - active.started))
                available.append(left)
                by_user[active.owner].append(left)
            for pending in self.waiting:
                own = by_user[pending.owner]
                start = max(min(available), sorted(own)[-self.per_user] if len(own) >= self.per_user else 0)
                if pending is ticket:
                    return {"waitSeconds": max(1, round(start)), "runSeconds": round(typical, 2)}
                end = start + spans.get(pending.profile, typical)
                available[available.index(min(available))] = end
                own.append(end)
            return {}

    @contextmanager
    def reserve(self, size, profile="chat", owner=None):
        ticket = Ticket(self, owner, size, profile)
        with self.lock:
            if self._available(owner):
                self._start(ticket)
            else:
                if len(self.waiting) >= self.max_waiting or self.waiting_bytes + size > 12 * 1024 * 1024:
                    raise QueueBusy("检测等待队列已满，请稍后重试")
                if sum(t.owner == owner for t in self.waiting) >= 2 * self.per_user:
                    raise QueueBusy("您的排队请求过多，请等待已有检测完成")
                self.waiting.append(ticket)
                self.peak_waiting = max(self.peak_waiting, len(self.waiting))
                self.waiting_bytes += size
        try:
            yield ticket
        finally:
            with self.lock:
                if ticket.started is None:
                    self.waiting.remove(ticket)
                    self.waiting_bytes -= size
                else:
                    self.running.remove(ticket)
                    if ticket.success:
                        self.durations[profile].append(time.monotonic() - ticket.started)
                    for pending in self.waiting:
                        if self._available(pending.owner):
                            self.waiting.remove(pending)
                            self.waiting_bytes -= pending.size
                            self._start(pending)
                            break


GENERAL = ForwardLane(32, 96, 4)
CYCLING = ForwardLane(8, 32, 2)
QUEUE_TIMEOUT = 300
QUEUE_NOTICE = 10


def forward_lane(kind, data):
    return CYCLING if kind == "chat" and data.get("testKind") == "pelican" else GENERAL


def request_profile(kind, data):
    if kind == "probe":
        return "probe"
    if data.get("testKind") in ("pelican", "fingerprint", "token"):
        return data["testKind"]
    return "stream" if data.get("streamResponse") is True else "chat"


def queue_updates(position, timeout):
    """Send a position on change and a heartbeat while awaiting admission."""
    start = time.monotonic()
    last, previous = start, 0
    announced = False
    if position.profile == "token":
        yield frame({"type": "waiting"})
    while (number := position()):
        now = time.monotonic()
        elapsed = now - start
        if elapsed >= timeout:
            raise QueueBusy(f"排队已超过 {timeout // 60} 分钟，请稍后重试")
        if elapsed >= QUEUE_NOTICE and (previous != number or now - last >= HEARTBEAT):
            announced = True
            previous, last = number, now
            yield frame({"type": "queue", "position": number, "elapsed": int(elapsed),
                         **position.lane.estimate(position)})
        elif now - last >= HEARTBEAT:
            last = now
            yield b": keepalive\n\n"
        else:
            yield None
    if announced:
        yield frame({"type": "queue", "position": 0})
    if position.profile == "token":
        yield frame({"type": "admitted"})


def valid_answer(body):
    # Inspect bounded ends only so timing estimates never require a second large response buffer.
    head = body[:4096].lstrip()
    tail = body[-4096:].rstrip()
    if head.startswith((b"data:", b"event:", b":")):
        return (b"[DONE]" in tail or b"message_stop" in tail or b'"finish_reason"' in tail) and b'"error"' not in tail
    if not head.startswith(b"{") or not tail.endswith(b"}"):
        return False
    if len(body) <= 8192:
        try:
            value = json.loads(body)
            return bool(value and not value.get("error"))
        except (ValueError, RecursionError):
            return False
    return b'"error"' not in head and b'"error"' not in tail


def successful_reply(kind, status, body):
    if not 200 <= status < 300 or not body:
        return False
    if kind == "probe":
        try:
            result = json.loads(body)
            parsed = result.get("json")
            return (200 <= result["status"] < 300 and not result.get("error")
                    and not (isinstance(parsed, dict) and parsed.get("error")))
        except (ValueError, KeyError, TypeError, AttributeError, RecursionError):
            return False
    return valid_answer(body)


def reply_frames(status, body):
    # Only the browser transport is framed. The model still receives a regular request.
    yield frame({"type": "status", "status": status})
    text = body.decode("utf-8", "replace")
    for offset in range(0, len(text), 32768):
        yield frame({"type": "chunk", "text": text[offset:offset + 32768]})
    yield frame({"type": "end"})


class ChatStream:
    def __init__(self, data, target_url, resolve, on_finish=lambda: None):
        self.data, self.target_url, self.resolve = data, target_url, resolve
        self.on_finish = on_finish
        self.queue = queue.Queue(maxsize=8)
        self.stopped = threading.Event()
        self.connection = self.sock = None
        self.started = time.monotonic()
        self.succeeded = False

    def send(self, value):
        while not self.stopped.is_set():
            try:
                self.queue.put(value, timeout=.2)
                return
            except queue.Full:
                pass

    def start(self):
        threading.Thread(target=self.run, name="chat-stream", daemon=True).start()

    def close(self):
        self.stopped.set()
        if self.sock:
            try:
                self.sock.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
        if self.connection:
            self.connection.close()

    def remaining(self):
        remaining = LONG_TIMEOUT - (time.monotonic() - self.started)
        if remaining <= 0 or self.stopped.is_set():
            raise TimeoutError()
        return remaining

    def run(self):
        try:
            data = self.data
            key = str(data.get("apiKey", ""))
            url = self.target_url(str(data.get("baseUrl", "")))
            address = self.resolve(url)
            parsed = urlsplit(url)
            cls = http.client.HTTPSConnection if parsed.scheme == "https" else http.client.HTTPConnection
            connection = self.connection = cls(parsed.hostname, parsed.port, timeout=min(30, self.remaining()))
            if address:
                connection._create_connection = lambda target, timeout, source_address=None, **kw: socket.create_connection((address, target[1]), timeout, source_address)
            headers = {"Content-Type": "application/json", "Accept": "text/event-stream, application/json"}
            headers.update({"x-api-key": key, "anthropic-version": "2023-06-01"} if url.endswith("/messages") else {"Authorization": "Bearer " + key})
            connection.connect()
            self.sock = connection.sock
            self.sock.settimeout(self.remaining())
            connection.request("POST", parsed.path or "/", json.dumps(data["payload"]).encode(), headers)
            self.sock.settimeout(self.remaining())
            upstream = connection.getresponse()
            if 300 <= upstream.status < 400:
                raise ValueError()
            self.send({"type": "status", "status": upstream.status})
            # Keep a possible secret prefix across reads so chunk boundaries cannot leak it.
            secret, pending = key.encode(), b""
            decoder = codecs.getincrementaldecoder("utf-8")("replace")
            size = 0
            head = bytearray()
            tail = b""
            while True:
                self.sock.settimeout(self.remaining())
                piece = upstream.read1(32768)
                if not piece:
                    break
                size += len(piece)
                if size > MAX_RESPONSE:
                    raise ValueError()
                if len(head) < 8192:
                    head.extend(piece[:8192 - len(head)])
                tail = (tail + piece)[-4096:]
                pending += piece
                if secret:
                    pending = pending.replace(secret, b"[redacted]")
                    hold = next((n for n in range(min(len(secret) - 1, len(pending)), 0, -1) if pending.endswith(secret[:n])), 0)
                else:
                    hold = 0
                ready, pending = (pending[:-hold], pending[-hold:]) if hold else (pending, b"")
                text = decoder.decode(ready)
                if text:
                    self.send({"type": "chunk", "text": text})
            text = decoder.decode(pending, final=True)
            if text:
                self.send({"type": "chunk", "text": text})
            sample = bytes(head) if size <= 8192 else bytes(head) + tail
            self.succeeded = 200 <= upstream.status < 300 and not self.stopped.is_set() and valid_answer(sample)
            self.send({"type": "end"})
        except TimeoutError:
            message = "本次生成已等待 30 分钟，请稍后手动重试。" if time.monotonic() - self.started >= LONG_TIMEOUT else "接口连接或等待响应超时，请检查中转站状态后手动重试。"
            self.send({"type": "error", "message": message})
        except Exception:
            self.send({"type": "error", "message": "接口连接中断或响应异常，请检查中转站状态后手动重试。"})
        finally:
            if self.connection:
                self.connection.close()
            self.on_finish()

    def events(self):
        self.start()
        try:
            yield b": connected\n\n"
            while True:
                if time.monotonic() - self.started >= LONG_TIMEOUT:
                    yield frame({"type": "error", "message": "本次生成已等待 30 分钟，请稍后手动重试。"})
                    return
                try:
                    event = self.queue.get(timeout=min(HEARTBEAT, self.remaining()))
                except queue.Empty:
                    yield b": keepalive\n\n"
                    continue
                yield frame(event)
                if event["type"] in ("end", "error"):
                    return
        finally:
            self.close()
