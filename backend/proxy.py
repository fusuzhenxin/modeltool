"""Browser compatibility proxy. Visitor credentials are never persisted."""
import http.client
import json
import socket
from contextlib import aclosing, asynccontextmanager
import time
import asyncio
import queue
from urllib.parse import urlsplit
from fastapi.responses import JSONResponse, Response, StreamingResponse
from starlette.concurrency import run_in_threadpool
from chat_stream import (ChatStream, LONG_TIMEOUT, HEARTBEAT, STREAM_HEADERS, frame,
                         forward_lane, queue_updates, QueueBusy, QUEUE_TIMEOUT,
                         reply_frames, request_profile, successful_reply, GENERAL, CYCLING)
from .runner import resolve_public


@asynccontextmanager
async def peak_history(directory):
    # Persist only high-water marks. Never write request details or queue identities.
    path = directory / "queue-peaks.json"
    lanes = {"general": GENERAL, "cycling": CYCLING}
    try:
        saved = json.loads(path.read_text(encoding="utf-8"))
        for name, lane in lanes.items():
            active, waiting = saved[name]
            with lane.lock:
                lane.peak = max(lane.peak, int(active))
                lane.peak_waiting = max(lane.peak_waiting, int(waiting))
    except (OSError, ValueError, TypeError, KeyError):
        saved = {}

    def save():
        nonlocal saved
        current = {name: [lane.peak, lane.peak_waiting] for name, lane in lanes.items()}
        if current != saved:
            try:
                tmp = path.with_suffix(".tmp")
                tmp.write_text(json.dumps(current), encoding="utf-8")
                tmp.replace(path)
                saved = current
            except OSError:
                pass  # Retry later without interrupting testing.

    async def poll():
        while True:
            await asyncio.sleep(10)
            if any(saved.get(name) != [lane.peak, lane.peak_waiting] for name, lane in lanes.items()):
                await run_in_threadpool(save)

    task = asyncio.create_task(poll())
    try:
        yield
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        await run_in_threadpool(save)


def observe_success(observer, status, body):
    if not observer or not 200 <= status < 300:
        return
    try:
        import serve
        text=body.decode('utf-8','replace')
        if not text.lstrip().startswith(('{','[')):
            complete=False
            for line in text.splitlines():
                if not line.startswith('data:'):continue
                raw=line[5:].strip()
                if raw=='[DONE]':complete=True;break
                try:
                    event=json.loads(raw)
                    if event.get('type')=='message_stop' or any(c.get('finish_reason') is not None for c in event.get('choices',[])):
                        complete=True
                except (ValueError,AttributeError):pass
            if not complete:
                return
            _,body=serve._collapse_stream(status,body,{'content-type':'text/event-stream'},False)
        data=json.loads(body)
        if not isinstance(data,dict) or data.get('error'):
            return
        content=data.get('content') or (data.get('choices') or [{}])[0].get('message',{}).get('content') or (data.get('choices') or [{}])[0].get('text')
        valid = bool(content.strip()) if isinstance(content,str) else isinstance(content,list) and any(
            isinstance(part,str) and part.strip() or isinstance(part,dict) and isinstance(part.get('text'),str) and part['text'].strip()
            for part in content)
        if valid:
            observer()
    except Exception:
        # Optional points accounting must not interrupt a model response.
        return


async def live_events(stream, observer=None):
    stream.start()
    last = time.monotonic()
    status, chunks = 0, []
    try:
        yield b": connected\n\n"
        while True:
            if time.monotonic() - stream.started >= LONG_TIMEOUT:
                yield frame({"type": "error", "message": "本次生成已等待 30 分钟，请稍后手动重试。"})
                return
            try:
                event = stream.queue.get_nowait()
            except queue.Empty:
                if time.monotonic() - last >= HEARTBEAT:
                    yield b": keepalive\n\n"
                    last = time.monotonic()
                await asyncio.sleep(.1)
                continue
            if observer:
                if event['type']=='status':status=event['status']
                elif event['type']=='chunk':chunks.append(event['text'])
                elif event['type']=='end':
                    await run_in_threadpool(observe_success,observer,status,''.join(chunks).encode())
            yield frame(event)
            last = time.monotonic()
            if event["type"] in ("end", "error"):
                return
    finally:
        stream.close()


async def queued_events(lane, kind, data, size, observer, streaming, owner):
    import serve
    profile = request_profile(kind, data)
    try:
        with lane.reserve(size, profile, owner) as position:
            for update in queue_updates(position, LONG_TIMEOUT if streaming else QUEUE_TIMEOUT):
                if update:
                    yield update
                await asyncio.sleep(.1)
            if not streaming:
                response = await run_in_threadpool(forward_browser, kind, data, observer)
                for event in reply_frames(response.status_code, response.body):
                    yield event
                position.success = successful_reply(kind, response.status_code, response.body)
                return
            # Start the generation timeout only after leaving the queue.
            stream = ChatStream(data, serve.target_url, resolve_public)
            async with aclosing(live_events(stream, observer)) as events:
                async for event in events:
                    yield event
            position.success = stream.succeeded
    except QueueBusy as exc:
        yield frame({"type": "error", "code": "site_queue", "message": str(exc)})


async def dispatch_browser(request, kind, raw, observer=None, owner=None):
    try:
        data = json.loads(raw)
        if not isinstance(data, dict) or not isinstance(data.get("payload"), dict):
            raise ValueError()
        if len(str(data.get("baseUrl", ""))) > 500 or len(str(data.get("apiKey", ""))) > 1000:
            raise ValueError()
    except (ValueError, RecursionError):
        return JSONResponse({"error": {"message": "检测请求格式不正确"}}, status_code=400)
    lane = forward_lane(kind, data)
    streaming = kind == "chat" and data.get("streamResponse") is True
    if streaming or (data.get("queueEvents") is True and lane.needs_queue(owner)):
        return StreamingResponse(queued_events(lane, kind, data, len(raw), observer, streaming, owner),
                                 media_type="text/event-stream", headers=STREAM_HEADERS)
    try:
        with lane.reserve(len(raw), request_profile(kind, data), owner) as position:
            deadline = time.monotonic() + QUEUE_TIMEOUT
            queued = position()
            while position():
                if await request.is_disconnected():
                    return Response(status_code=499)
                if time.monotonic() >= deadline:
                    raise QueueBusy("等待检测名额超时，请稍后重试")
                await asyncio.sleep(.2)
            if queued and await request.is_disconnected():
                return Response(status_code=499)
            response = await run_in_threadpool(forward_browser, kind, data, observer)
            position.success = successful_reply(kind, response.status_code, response.body)
            return response
    except QueueBusy as exc:
        error = {"status": 429, "error": str(exc)} if kind == "probe" else {"error": {"message": str(exc)}}
        return JSONResponse(error, status_code=429, headers={"Retry-After": "5", "X-ModelTool-Queue": "busy"})


def forward_browser(kind, data, observer=None):
    import serve
    connection = None
    started = time.monotonic()
    try:
        base, key = str(data.get("baseUrl", "")), str(data.get("apiKey", ""))
        url = serve.target_url(base)
        address = resolve_public(url)
        parsed = urlsplit(url)
        anthropic = url.endswith("/messages")
        headers = {"Content-Type": "application/json"}
        headers.update({"x-api-key": key, "anthropic-version": "2023-06-01"} if anthropic else {"Authorization": "Bearer " + key})
        connection_type = http.client.HTTPSConnection if parsed.scheme == "https" else http.client.HTTPConnection
        token_sample = kind == "chat" and data.get("testKind") == "token"
        connection = connection_type(parsed.hostname, parsed.port, timeout=30 if token_sample else 120)
        connection._create_connection = lambda target, timeout, source_address=None, **kw: socket.create_connection((address, target[1]), timeout, source_address)
        connection.request("POST", parsed.path or "/", json.dumps(data["payload"]).encode(), headers)
        upstream = connection.getresponse()
        status, kept = upstream.status, dict(upstream.headers)
        chunks, size = [], 0
        while True:
            remaining = (30 if token_sample else 180) - (time.monotonic() - started)
            if remaining <= 0:
                raise TimeoutError()
            if connection.sock:
                connection.sock.settimeout(min(remaining, 120))
            piece = upstream.read1(32768)
            if not piece:
                break
            size += len(piece)
            if size > 5 * 1024 * 1024:
                raise ValueError()
            chunks.append(piece)
        body = b"".join(chunks)
        if 300 <= status < 400:
            raise ValueError()
        if key:
            body = body.replace(key.encode(), b"[redacted]")
        observe_success(observer,status,body)
        if kind == "probe":
            text = body.decode("utf-8", "replace")
            try:
                parsed_body = json.loads(text)
            except ValueError:
                parsed_body = None
            allowed = {"content-type", "x-request-id", "openai-version", "anthropic-request-id"}
            return JSONResponse({"status": status, "text": text[:20000], "json": parsed_body, "headers": {k: v for k, v in kept.items() if k.lower() in allowed}, "elapsedMs": round((time.monotonic() - started) * 1000), "error": ""})
        status, body = serve._collapse_stream(status, body, kept, anthropic)
        return Response(body, status_code=status, media_type="application/json")
    except Exception:
        message = "接口请求失败，请检查公网地址、网络和密钥；服务器不会保存密钥或错误正文。"
        if kind == "probe":
            return JSONResponse({"status": 0, "text": "", "json": None, "headers": {}, "elapsedMs": round((time.monotonic() - started) * 1000), "error": message})
        return JSONResponse({"error": {"message": message}}, status_code=502)
    finally:
        if connection:
            connection.close()
