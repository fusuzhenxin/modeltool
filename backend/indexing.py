"""Persisted IndexNow reconciliation for canonical public pages only."""
from contextlib import asynccontextmanager
from email.utils import parsedate_to_datetime
import json
import logging
import os
from pathlib import Path
import tempfile
import threading
import time
import urllib.error
import urllib.request
from urllib.parse import urlsplit

from .core import ROOT
from .public_pages import ORIGIN, public_inventory

KEY = '9bfab59fdc9f48a9b81ae34db34fcf38'
KEY_PATH = '/indexnow-key.txt'
ENDPOINT = 'https://api.indexnow.org/indexnow'
BATCH_SIZE = 10000
INTERVAL = 300
INITIAL_DELAY = 20
logger = logging.getLogger(__name__)


def public_url(url):
    parsed = urlsplit(url)
    return parsed.scheme == 'https' and parsed.netloc == 'www.modeltool.cn' and not parsed.fragment and not parsed.path.startswith(('/api/', '/admin', '/sponsor'))


def retry_seconds(value, now):
    try:
        return max(60, min(86400, int(value)))
    except (ValueError, TypeError):
        try:
            return max(60, min(86400, parsedate_to_datetime(value).timestamp() - now))
        except (ValueError, TypeError, OverflowError):
            return 0


def submit(urls):
    if not urls or len(urls) > BATCH_SIZE or not all(public_url(url) for url in urls):
        raise ValueError('IndexNow 仅提交本站公开规范 URL，每批最多 10000 条')
    payload = {'host': 'www.modeltool.cn', 'key': KEY, 'keyLocation': ORIGIN + KEY_PATH, 'urlList': urls}
    request = urllib.request.Request(ENDPOINT, data=json.dumps(payload).encode(), headers={'Content-Type': 'application/json; charset=utf-8', 'User-Agent': 'ModelTool-IndexNow/1.0'}, method='POST')
    try:
        with urllib.request.urlopen(request, timeout=20) as response:
            return response.status, 0
    except urllib.error.HTTPError as error:
        return error.code, retry_seconds((error.headers or {}).get('Retry-After'), time.time())
    except (urllib.error.URLError, TimeoutError, OSError):
        return 0, 0


class IndexNow:
    def __init__(self, db, sender=submit, clock=time.time):
        self.db, self.sender, self.clock = db, sender, clock
        self.path = db.directory / 'indexnow-state.json'
        self.lock = threading.Lock()

    def state(self):
        try:
            result = json.loads(self.path.read_text(encoding='utf-8'))
            if isinstance(result, dict) and isinstance(result.get('urls'), dict):
                return result
        except (OSError, ValueError):
            pass
        return {'version': 1, 'urls': {}, 'failures': 0, 'next_attempt': 0}

    def save(self, state):
        temporary = None
        try:
            with tempfile.NamedTemporaryFile('w', encoding='utf-8', dir=self.db.directory, prefix='.indexnow-', suffix='.json', delete=False) as stream:
                temporary = Path(stream.name)
                os.chmod(temporary, 0o600)
                json.dump(state, stream, ensure_ascii=False)
                stream.flush()
                os.fsync(stream.fileno())
            os.replace(temporary, self.path)
        finally:
            if temporary and temporary.exists():
                temporary.unlink()

    def sync(self):
        with self.lock:
            state = self.state()
            now = self.clock()
            if now < state.get('next_attempt', 0):
                return {'submitted': 0, 'retry_at': state['next_attempt']}
            inventory = public_inventory(self.db, (ROOT / 'sitemap.xml').read_text(encoding='utf-8'))
            current = {entry['loc']: entry['revision'] for entry in inventory if public_url(entry['loc'])}
            previous = {url: revision for url, revision in state['urls'].items() if public_url(url)}
            pending = [(url, revision) for url, revision in current.items() if previous.get(url) != revision]
            pending += [(url, 'removed') for url, revision in previous.items() if url not in current and revision != 'removed']
            if not pending:
                return {'submitted': 0, 'pending': 0}
            batch = pending[:BATCH_SIZE]
            status, retry_after = self.sender([url for url, _ in batch])
            state.update(last_attempt=now, last_status=status, total_public_urls=len(current), pending=len(pending))
            if status in (200, 202):
                previous.update(batch)
                state.update(urls=previous, failures=0, next_attempt=0, submitted=len(batch), pending=len(pending)-len(batch), last_success=now, verification_pending=status == 202)
            else:
                failures = state.get('failures', 0) + 1
                delay = retry_after or min(86400, INTERVAL * 2 ** min(failures, 8))
                state.update(failures=failures, next_attempt=now+delay, submitted=0)
            self.save(state)
            logger.info('IndexNow status=%s submitted=%s pending=%s', status, state['submitted'], state['pending'])
            return {'status': status, 'submitted': state['submitted'], 'pending': state['pending']}


def lifespan(db):
    @asynccontextmanager
    async def service(app):
        if os.environ.get('MODELTOOL_INDEXNOW_ENABLED') != '1':
            yield
            return
        stop = threading.Event()
        reconciler = IndexNow(db)
        def dispatch():
            if stop.wait(INITIAL_DELAY):
                return
            while not stop.is_set():
                try:
                    reconciler.sync()
                except Exception:
                    logger.exception('IndexNow synchronization failed')
                stop.wait(INTERVAL)
        thread = threading.Thread(target=dispatch, name='indexnow-dispatcher', daemon=True)
        thread.start()
        try:
            yield
        finally:
            stop.set()
            thread.join(timeout=0.2)
    return service
