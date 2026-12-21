"""Browser compatibility proxy. Visitor credentials are never persisted."""
import http.client
import json
import socket
import threading
import time
import asyncio
import queue
from urllib.parse import urlsplit
from fastapi.responses import JSONResponse, Response, StreamingResponse
from chat_stream import ChatStream, LONG_TIMEOUT, HEARTBEAT, STREAM_HEADERS, frame
from .runner import resolve_public

_slots = threading.BoundedSemaphore(8)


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
                    from starlette.concurrency import run_in_threadpool
                    await run_in_threadpool(observe_success,observer,status,''.join(chunks).encode())
            yield frame(event)
            last = time.monotonic()
            if event["type"] in ("end", "error"):
                return
    finally:
        stream.close()


def forward_browser(kind, raw, observer=None):
    import serve
    if not _slots.acquire(blocking=False):
        return JSONResponse({"error": {"message": "检测请求较多，请稍后重试"}}, status_code=429)
    connection = None
    handed_off = False
    started = time.monotonic()
    try:
        data = json.loads(raw)
        if not isinstance(data, dict) or not isinstance(data.get("payload"), dict):
            raise ValueError()
        base, key = str(data.get("baseUrl", "")), str(data.get("apiKey", ""))
        if len(base) > 500 or len(key) > 1000:
            raise ValueError()
        if kind == "chat" and data.get("streamResponse") is True:
            stream = ChatStream(data, serve.target_url, resolve_public, _slots.release)
            response = StreamingResponse(live_events(stream, observer), media_type="text/event-stream", headers=STREAM_HEADERS)
            handed_off = True
            return response
        url = serve.target_url(base)
        address = resolve_public(url)
        parsed = urlsplit(url)
        anthropic = url.endswith("/messages")
        headers = {"Content-Type": "application/json"}
        headers.update({"x-api-key": key, "anthropic-version": "2023-06-01"} if anthropic else {"Authorization": "Bearer " + key})
        connection_type = http.client.HTTPSConnection if parsed.scheme == "https" else http.client.HTTPConnection
        connection = connection_type(parsed.hostname, parsed.port, timeout=120)
        connection._create_connection = lambda target, timeout, source_address=None, **kw: socket.create_connection((address, target[1]), timeout, source_address)
        connection.request("POST", parsed.path or "/", json.dumps(data["payload"]).encode(), headers)
        upstream = connection.getresponse()
        status, kept = upstream.status, dict(upstream.headers)
        chunks, size = [], 0
        while True:
            remaining = 180 - (time.monotonic() - started)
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
        if not handed_off:
            _slots.release()
