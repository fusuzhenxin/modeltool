"""Run once per systemd timer tick. No dependency on the web or worker process."""
import argparse
import json
import os
import re
import shutil
import smtplib
import sqlite3
import ssl
import subprocess
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage
from email.utils import formatdate, make_msgid
from pathlib import Path

from cryptography.fernet import Fernet

DATA = Path("/var/lib/modeltool")
STATE = Path("/var/lib/modeltool-monitor/state.json")
SITE = "https://www.modeltool.cn"
PAGES = {"/api/health": "健康接口", "/": "首页", "/trace.html": "指纹检测页"}
UNITS = {"modeltool-web.service": "Web", "modeltool-worker.service": "Worker"}


def stamp(t):
    return datetime.fromtimestamp(t, timezone(timedelta(hours=8))).strftime("%m-%d %H:%M:%S")


def duration(seconds):
    minutes, seconds = divmod(max(0, int(seconds)), 60)
    return f"{minutes} 分 {seconds} 秒"


def probe(path):
    request = urllib.request.Request(SITE + path, headers={
        "User-Agent": "Mozilla/5.0 (compatible; ModelToolMonitor/1.0)",
        "Cache-Control": "no-cache",
    })
    try:
        with urllib.request.urlopen(request, timeout=6) as response:
            if response.status != 200 or response.url != request.full_url:
                return f"HTTP {response.status} 或异常跳转"
            data = response.read(256 * 1024)
            if path == "/api/health":
                value = json.loads(data)
                if value.get("ok") is not True or value.get("service") != "modeltool-operations":
                    return "健康检查未通过"
            elif (b"js/trace.js" if path == "/trace.html" else b"js/pages.js") not in data:
                return "缺少页面脚本"
    except urllib.error.HTTPError as exc:
        return f"HTTP {exc.code}"
    except Exception as exc:
        return type(getattr(exc, "reason", exc)).__name__
    return ""


def check(state, now, name, problem, threshold=3):
    issues = state.setdefault("issues", {})
    if problem:
        item = issues.setdefault(name, {"start": now, "bad": 0})
        item.update(bad=item["bad"] + 1, good=0, detail=problem)
        if item["bad"] == threshold:
            record(state, now, "告警", f"{name}，{problem}，首次异常 {stamp(item['start'])}")
    elif name in issues:
        item = issues[name]
        if item["bad"] < threshold:
            del issues[name]
        else:
            item["good"] += 1
            if item["good"] == 1:
                item["end"] = now
            else:
                record(state, now, "恢复", f"{name}，异常约 {duration(item['end'] - item['start'])}")
                del issues[name]


def record(state, now, kind, message):
    entry = f"{stamp(now)} 【{kind}】{message}"
    print(entry, flush=True)
    pending = state.setdefault("pending", [])
    pending.append(entry)
    if len(pending) > 80:
        pending[1:3] = ["……部分中间事件已合并……"]


def tick(state, now, boot):
    last = state.get("last", now)
    if boot != state.get("boot", boot) or now - last > 150:
        event = "服务器已重启" if boot != state.get("boot") else "监控已恢复运行"
        record(state, now, "补报", f"{event}，上次巡检 {stamp(last)}，间隔 {duration(now-last)}。"
               "此间隔不代表实际停机时长。")
        state.pop("cpu", None)
        state.pop("starts", None)
    state.update(last=now, boot=boot)


def resources(state, now):
    fields = list(map(int, Path("/proc/stat").read_text().splitlines()[0].split()[1:9]))
    total, idle = sum(fields), fields[3] + fields[4]
    prev = state.get("cpu")
    if prev and total > prev[0]:
        cpu = 100 * (1 - (idle - prev[1]) / (total - prev[0]))
        check(state, now, "CPU 持续繁忙", f"使用率 {cpu:.1f}%" if cpu >= 95 else "", 10)
    state["cpu"] = [total, idle]
    mem = int(re.search(r"MemAvailable:\s+(\d+)", Path("/proc/meminfo").read_text())[1]) // 1024
    check(state, now, "可用内存不足", f"仅剩 {mem} MiB" if mem < 300 else "", 6)
    disk = shutil.disk_usage(DATA)
    free = disk.free / 2**30
    check(state, now, "数据盘空间不足", f"仅剩 {free:.2f} GiB" if free < 3 else "")


def database(state, now, monitor_worker=True):
    url = (DATA / "operations.sqlite3").as_uri() + "?mode=ro"
    with closing(sqlite3.connect(url, uri=True, timeout=2)) as db:
        row = db.execute("SELECT data FROM entities WHERE kind='mail_settings' AND id='smtp'").fetchone()
        cfg = json.loads(row[0]) if row else {}
        # Keep the last encrypted settings for alerts when SQLite is unavailable.
        state["mail"] = {k: cfg[k] for k in ("enabled", "host", "port", "security", "username",
                         "from_email", "notify_email", "password_cipher") if k in cfg}
        if not monitor_worker:
            state.get("issues", {}).pop("Worker 心跳异常", None)
            return
        beat = db.execute("SELECT heartbeat FROM worker WHERE id=1").fetchone()
    age = int(now - beat[0]) if beat else None
    check(state, now, "Worker 心跳异常", "未记录心跳" if age is None else
          f"已 {age} 秒没有更新" if age > 100 else "", 2)


def unit_status():
    return subprocess.check_output(["systemctl", "show", *UNITS, "-p", "Id", "-p", "ActiveState",
                                    "-p", "SubState", "-p", "UnitFileState", "-p", "ExecMainStartTimestampMonotonic"],
                                   timeout=4, text=True)


def worker_required(raw):
    # During migration only the web host may be active. Fail closed on unknown status.
    if os.getenv("MODELTOOL_MONITOR_WORKER") == "auto":
        for block in raw.strip().split("\n\n"):
            fields = dict(line.split("=", 1) for line in block.splitlines() if "=" in line)
            if fields.get("Id") == "modeltool-worker.service":
                return not (fields.get("UnitFileState") == "disabled" and fields.get("ActiveState") == "inactive")
    return True


def services(state, now, raw):
    if not raw:
        raise RuntimeError("systemctl failed")
    active = set()
    starts = state.setdefault("starts", {})
    for block in raw.strip().split("\n\n"):
        unit = dict(line.split("=", 1) for line in block.splitlines())
        if unit.get("ActiveState") == "active" and unit.get("SubState") == "running":
            active.add(unit["Id"])
            key = unit["Id"]
            started = unit.get("ExecMainStartTimestampMonotonic")
            if started and starts.get(key, started) != started and key in UNITS:
                record(state, now, "提醒", f"{UNITS[key]} 服务已重新启动（包括发布或手动重启），当前运行中。")
            starts[key] = started
    if not worker_required(raw):
        active.add("modeltool-worker.service")
    missing = "、".join(label for unit, label in UNITS.items() if unit not in active)
    check(state, now, "服务未运行", missing)


def kernel(state, now):
    since = min(state.get("journal", now), now)
    if since == now:
        state["journal"] = now
        return
    output = subprocess.check_output(["journalctl", "-k", "--no-pager", "-o", "cat",
                                      "--since", f"@{since}", "--until", f"@{now}"],
                                     text=True, errors="replace", timeout=5)
    count = len(re.findall(r"(?i)\bkilled process \d+", output))
    if count:
        record(state, now, "告警", f"服务器内存耗尽，内核终止了 {count} 个进程，请核对系统日志。")
    state["journal"] = now


def collect(state, now, units):
    tick(state, now, Path("/proc/sys/kernel/random/boot_id").read_text().strip())
    with ThreadPoolExecutor(max_workers=3) as pool:
        results = dict(zip(PAGES, pool.map(probe, PAGES)))
    failures = "，".join(f"{PAGES[p]} {err}" for p, err in results.items() if err)
    check(state, now, "网站访问异常", failures)
    for name, fn in (("数据库", lambda s, t: database(s, t, worker_required(units))), ("系统资源", resources),
                     ("服务状态", lambda s, t: services(s, t, units)), ("内核日志", kernel)):
        try:
            fn(state, now)
            error = ""
        except Exception as exc:
            error = type(exc).__name__
        check(state, now, name + "检查失败", error)
    state["web"] = failures or "三个页面检查均正常"


def send(cfg, subject, body):
    if not cfg.get("enabled"):
        raise ValueError("SMTP disabled")
    mail = EmailMessage()
    mail["From"] = cfg["from_email"]
    mail["To"] = cfg["notify_email"]
    mail["Subject"] = subject
    mail["Date"] = formatdate()
    mail["Message-ID"] = make_msgid(domain="modeltool.cn")
    mail.set_content(body)
    context = ssl.create_default_context()
    host, port = cfg["host"], cfg["port"]
    smtp = (smtplib.SMTP_SSL(host, port, timeout=8, context=context)
            if cfg["security"] == "ssl" else smtplib.SMTP(host, port, timeout=8))
    try:
        if cfg["security"] != "ssl":
            smtp.starttls(context=context)
        if cfg["username"]:
            cipher = Fernet((DATA / "encryption.key").read_bytes())
            password = cipher.decrypt(cfg["password_cipher"].encode()).decode()
            smtp.ehlo_or_helo_if_needed()
            if "LOGIN" in smtp.esmtp_features.get("auth", "").upper().split():
                smtp.user, smtp.password = cfg["username"], password
                smtp.auth("LOGIN", smtp.auth_login, initial_response_ok=False)
            else:
                smtp.login(cfg["username"], password, initial_response_ok=False)
        smtp.send_message(mail)
    finally:
        smtp.close()


def deliver(state, now):
    pending = state.get("pending")
    if not pending or now < state.get("retry_at", 0):
        return
    events = "\n".join(pending)
    title = "状态更新" if len(pending) > 1 else pending[0].split("【")[1].split("】")[0]
    body = f"{SITE}\n北京时间\n\n{events}\n\n本轮网站检查：{state['web']}"
    try:
        send(state.get("mail", {}), f"【ModelTool {title}】{pending[-1].split('】')[-1][:42]}", body)
    except Exception as exc:
        state["attempt"] = min(5, state.get("attempt", 0) + 1)
        state["retry_at"] = now + min(300, 30 * 2 ** (state["attempt"] - 1))
        print("SMTP retry scheduled", type(exc).__name__)
        return
    print("SMTP accepted", len(pending), "events")
    pending.clear()
    state.update(attempt=0, retry_at=0)


def save(state):
    tmp = STATE.with_suffix(".tmp")
    with tmp.open("w", encoding="utf-8") as out:
        json.dump(state, out, ensure_ascii=False)
        out.flush()
        os.fsync(out.fileno())
    tmp.replace(STATE)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true", help="read-only preflight, no messages")
    args = parser.parse_args()
    os.umask(0o077)
    # This host requires root for systemctl show. Drop privileges before any
    # network, SQLite or state access. Use the same UID as the SQLite owner.
    try:
        units = unit_status()
    except (OSError, subprocess.SubprocessError):
        units = ""
    if os.getuid() == 0:
        import grp
        os.setgroups([grp.getgrnam("systemd-journal").gr_gid])
        os.setgid(10001)
        os.setuid(10001)
    state = {} if args.check or not STATE.exists() else json.loads(STATE.read_text("utf-8"))
    now = int(time.time())
    collect(state, now, units)
    if args.check:
        cfg = state.get("mail", {})
        if cfg.get("username"):
            Fernet((DATA / "encryption.key").read_bytes()).decrypt(cfg["password_cipher"].encode())
        print(state["web"], state["issues"], "SMTP enabled:", bool(cfg.get("enabled")))
        return int(bool(state["issues"]) or not cfg.get("enabled"))
    save(state)
    if state.get("pending"):
        deliver(state, now)
        save(state)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
