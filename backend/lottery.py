"""Points-funded lottery rounds, immutable published rules and verifiable draws."""
from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import logging
import secrets
from contextlib import asynccontextmanager, suppress
from datetime import datetime
from typing import Literal

from fastapi import Depends, HTTPException, Query
from pydantic import Field, field_validator, model_validator
from starlette.concurrency import run_in_threadpool

from .core import ident, now
from .members import credit
from .models import StrictModel, web_url

ALGORITHM = 'sha256-fisher-yates-v1'


class RoundSpec(StrictModel):
    title: str = Field(min_length=1, max_length=80)
    description: str = Field(default='', max_length=500)
    prize_title: str = Field(min_length=1, max_length=80)
    prize_value: str = Field(default='', max_length=40)
    prize_count: int = Field(ge=1, le=500)
    image: str = Field(default='', max_length=500)
    sponsor: str = Field(default='', max_length=80)
    sponsor_url: str = Field(default='', max_length=500)
    instructions: str = Field(default='', max_length=1500)
    points: int = Field(default=20, ge=0, le=100000)
    per_member_limit: int = Field(default=3, ge=1, le=100)
    ticket_limit: int = Field(default=100000, ge=1, le=100000)
    unique_winners: bool = True
    automatic: bool = True
    delivery_kind: Literal['code', 'manual'] = 'manual'
    opens_at: datetime
    closes_at: datetime
    draw_at: datetime
    reveal_at: datetime
    codes: list[str] = Field(default_factory=list, max_length=1000)
    version: int | None = Field(default=None, ge=1)

    @field_validator('image', 'sponsor_url')
    @classmethod
    def url(cls, value, info):
        return web_url(value, image=info.field_name == 'image') if value else ''

    @field_validator('codes')
    @classmethod
    def clean_codes(cls, values):
        values = [value.strip() for value in values]
        if any(not value or len(value) > 2000 or any(ord(c) < 32 for c in value) for value in values):
            raise ValueError('每个兑换码须为 1～2000 字符的单行内容')
        if len(set(values)) != len(values):
            raise ValueError('导入内容中有重复兑换码')
        return values

    @model_validator(mode='after')
    def schedule(self):
        dates = (self.opens_at, self.closes_at, self.draw_at, self.reveal_at)
        if any(value.tzinfo is None or value.utcoffset() is None for value in dates):
            raise ValueError('活动时间必须包含时区')
        if not self.opens_at < self.closes_at <= self.draw_at <= self.reveal_at:
            raise ValueError('时间须满足：报名开始 < 截止 ≤ 开奖 ≤ 结果公开')
        if self.prize_count > self.ticket_limit:
            raise ValueError('奖品数量不能大于总份额上限')
        return self


class Join(StrictModel):
    quantity: int = Field(default=1, ge=1, le=100)
    expected_points: int = Field(ge=0, le=100000)
    request_id: str = Field(pattern=r'^[a-zA-Z0-9_-]{16,80}$')


class Command(StrictModel):
    version: int = Field(ge=1)
    reason: str = Field(default='', max_length=200)


class Delivery(StrictModel):
    delivery: str = Field(min_length=1, max_length=2000)


def install(db):
    with db.connect(write=True) as con:
        con.executescript('''
            CREATE TABLE IF NOT EXISTS lottery_rounds (
                id TEXT PRIMARY KEY, data TEXT NOT NULL, state TEXT NOT NULL,
                version INTEGER NOT NULL, seed_cipher TEXT NOT NULL, commitment TEXT NOT NULL,
                snapshot_hash TEXT NOT NULL DEFAULT '', created REAL NOT NULL, drawn_at REAL,
                cancellation_reason TEXT NOT NULL DEFAULT ''
            );
            CREATE TABLE IF NOT EXISTS lottery_purchases (
                id TEXT PRIMARY KEY, round_id TEXT NOT NULL, member_id TEXT NOT NULL,
                request_id TEXT NOT NULL, quantity INTEGER NOT NULL, cost INTEGER NOT NULL,
                created REAL NOT NULL, UNIQUE(round_id,member_id,request_id)
            );
            CREATE TABLE IF NOT EXISTS lottery_tickets (
                round_id TEXT NOT NULL, number INTEGER NOT NULL, member_id TEXT NOT NULL,
                purchase_id TEXT NOT NULL, created REAL NOT NULL, PRIMARY KEY(round_id,number)
            );
            CREATE INDEX IF NOT EXISTS lottery_tickets_owner ON lottery_tickets(member_id,round_id);
            CREATE TABLE IF NOT EXISTS lottery_rewards (
                id TEXT PRIMARY KEY, round_id TEXT NOT NULL, fingerprint TEXT UNIQUE NOT NULL,
                cipher TEXT NOT NULL, win_id TEXT UNIQUE
            );
            CREATE INDEX IF NOT EXISTS lottery_rewards_round ON lottery_rewards(round_id,win_id);
            CREATE TABLE IF NOT EXISTS lottery_wins (
                id TEXT PRIMARY KEY, round_id TEXT NOT NULL, number INTEGER NOT NULL,
                member_id TEXT NOT NULL, position INTEGER NOT NULL, status TEXT NOT NULL,
                delivery_cipher TEXT NOT NULL, delivered_at REAL, UNIQUE(round_id,number)
            );
        ''')


def load(con, key):
    row = con.execute('SELECT * FROM lottery_rounds WHERE id=?', (key,)).fetchone()
    if not row:
        raise HTTPException(404, '抽奖轮次不存在')
    return dict(row)


def status(row, current=None):
    current = now() if current is None else current
    cfg = json.loads(row['data'])
    if row['state'] in ('draft', 'cancelled'):
        return row['state']
    if row['state'] == 'drawn':
        return 'completed' if current >= cfg['reveal_at'] else 'revealing'
    if current < cfg['opens_at']:
        return 'scheduled'
    if current < cfg['closes_at']:
        return 'open'
    return 'closed'


def masked_name(value):
    return (value[:1] + '***' + (value[-1:] if len(value) > 1 else '')) if value else '用户***'


def snapshot(con, key):
    # Public pseudonyms distinguish accounts without exposing email or account IDs.
    rows = con.execute('SELECT number,member_id FROM lottery_tickets WHERE round_id=? ORDER BY number', (key,))
    tickets = [{'number': row['number'], 'participant': hashlib.sha256((key + ':' + row['member_id']).encode()).hexdigest()[:24]} for row in rows]
    raw = json.dumps(tickets, separators=(',', ':'), sort_keys=True).encode()
    return tickets, hashlib.sha256(raw).hexdigest()


def winning_numbers(tickets, seed, snapshot_hash, count, unique_winners):
    """Deterministic unbiased Fisher-Yates shuffle, reproducible from the proof."""
    pool = list(tickets)
    chosen, members, counter = [], set(), 0
    for index in range(len(pool)):
        size = len(pool) - index
        ceiling = (1 << 256) - ((1 << 256) % size)
        while True:
            material = f'{ALGORITHM}:{seed}:{snapshot_hash}:{counter}'.encode()
            value = int.from_bytes(hashlib.sha256(material).digest(), 'big')
            counter += 1
            if value < ceiling:
                break
        other = index + value % size
        pool[index], pool[other] = pool[other], pool[index]
        ticket = pool[index]
        if unique_winners and ticket['participant'] in members:
            continue
        members.add(ticket['participant'])
        chosen.append(ticket['number'])
        if len(chosen) >= count:
            break
    return chosen


def draw(db, key, actor='lottery:auto', expected_version=None):
    with db.connect(write=True) as con:
        row = load(con, key)
        if row['state'] == 'drawn':
            return {'ok': True, 'already_drawn': True}
        if row['state'] != 'published':
            raise HTTPException(409, '只能对已发布的轮次开奖')
        if expected_version is not None and row['version'] != expected_version:
            raise HTTPException(409, '轮次已更新，请刷新后重试')
        cfg = json.loads(row['data'])
        if now() < cfg['draw_at']:
            raise HTTPException(409, '尚未到设定的开奖时间')
        tickets, snapshot_hash = snapshot(con, key)
        seed = db.decrypt(row['seed_cipher'])
        selected = winning_numbers(tickets, seed, snapshot_hash, cfg['prize_count'], cfg['unique_winners'])
        rewards = con.execute('SELECT id,cipher FROM lottery_rewards WHERE round_id=? AND win_id IS NULL ORDER BY id', (key,)).fetchall()
        if cfg['delivery_kind'] == 'code' and len(rewards) < len(selected):
            raise HTTPException(409, '奖池兑换码不足，未执行开奖')
        for position, number in enumerate(selected, 1):
            member = con.execute('SELECT member_id FROM lottery_tickets WHERE round_id=? AND number=?', (key, number)).fetchone()[0]
            win_id = ident()
            automatic = cfg['delivery_kind'] == 'code'
            con.execute('INSERT INTO lottery_wins VALUES(?,?,?,?,?,?,?,?)', (
                win_id, key, number, member, position, 'delivered' if automatic else 'pending',
                rewards[position - 1]['cipher'] if automatic else '', now() if automatic else None))
            if automatic:
                con.execute('UPDATE lottery_rewards SET win_id=? WHERE id=?', (win_id, rewards[position - 1]['id']))
        con.execute("UPDATE lottery_rounds SET state='drawn',snapshot_hash=?,drawn_at=?,version=version+1 WHERE id=?", (snapshot_hash, now(), key))
        db.audit(actor, 'lottery_drawn', key, con)
        return {'ok': True, 'winners': len(selected)}


def draw_due(db):
    with db.connect() as con:
        keys = [row['id'] for row in con.execute("SELECT id FROM lottery_rounds WHERE state='published' AND json_extract(data,'$.automatic')=1 AND json_extract(data,'$.draw_at')<=?", (now(),))]
    for key in keys:
        try:
            draw(db, key)
        except HTTPException:
            logging.getLogger(__name__).warning('Lottery round %s needs operator attention', key)


@asynccontextmanager
async def lifespan(db):
    async def schedule():
        while True:
            try:
                await run_in_threadpool(draw_due, db)
            except Exception:
                logging.getLogger(__name__).exception('Lottery scheduler failed; retrying')
            await asyncio.sleep(2)
    task = asyncio.create_task(schedule())
    try:
        yield
    finally:
        task.cancel()
        with suppress(asyncio.CancelledError):
            await task


def register(app, db, admin_session, member_session, require_active):
    install(db)
    secret = (db.directory / 'encryption.key').read_bytes()

    def serialize(con, row, admin=False):
        cfg = json.loads(row['data'])
        totals = con.execute('SELECT COUNT(*) tickets,COUNT(DISTINCT member_id) participants FROM lottery_tickets WHERE round_id=?', (row['id'],)).fetchone()
        result = cfg | {'id': row['id'], 'status': status(row), 'state': row['state'], 'version': row['version'],
                        'tickets': totals['tickets'], 'participants': totals['participants'], 'commitment': row['commitment'],
                        'algorithm': ALGORITHM, 'created': row['created'], 'cancellation_reason': row['cancellation_reason'], 'winners': []}
        if status(row) == 'completed' or admin:
            result['winners'] = [{'number': win['number'], 'name': masked_name(win['name']), 'position': win['position'],
                                  **({'id': win['id'], 'member_id': win['member_id'], 'email': win['email'], 'status': win['status']} if admin else {})}
                                 for win in con.execute('SELECT w.*,a.name,a.email FROM lottery_wins w JOIN member_accounts a ON a.id=w.member_id WHERE round_id=? ORDER BY position', (row['id'],))]
        if status(row) == 'completed':
            result.update(seed=db.decrypt(row['seed_cipher']), snapshot_hash=row['snapshot_hash'], drawn_at=row['drawn_at'])
        if admin:
            result['available_codes'] = con.execute('SELECT COUNT(*) FROM lottery_rewards WHERE round_id=? AND win_id IS NULL', (row['id'],)).fetchone()[0]
        return result

    def published(con, key):
        row = load(con, key)
        if row['state'] == 'draft':
            raise HTTPException(404, '抽奖轮次不存在')
        return row

    @app.get('/api/public/lottery')
    def catalog():
        with db.connect() as con:
            rows = [dict(row) for row in con.execute("SELECT * FROM lottery_rounds WHERE state!='draft' ORDER BY created DESC LIMIT 60")]
            current = next((row for row in rows if row['state'] == 'published'), rows[0] if rows else None)
            return {'current': serialize(con, current) if current else None,
                    'rounds': [serialize(con, row) for row in rows if row['state'] == 'published'],
                    'history': [serialize(con, row) for row in rows if row['state'] in ('drawn', 'cancelled')]}

    @app.get('/api/public/lottery/{key}')
    def detail(key: str):
        with db.connect() as con:
            return serialize(con, published(con, key))

    @app.get('/api/public/lottery/{key}/proof')
    def proof(key: str):
        with db.connect() as con:
            row = published(con, key)
            if status(row) != 'completed':
                raise HTTPException(409, '结果公开后可下载验证数据')
            tickets, snapshot_hash = snapshot(con, key)
            cfg = json.loads(row['data'])
            return {'round_id': key, 'algorithm': ALGORITHM, 'commitment': row['commitment'],
                    'seed': db.decrypt(row['seed_cipher']), 'snapshot_hash': snapshot_hash,
                    'prize_count': cfg['prize_count'], 'unique_winners': cfg['unique_winners'], 'tickets': tickets,
                    'winning_numbers': [win[0] for win in con.execute('SELECT number FROM lottery_wins WHERE round_id=? ORDER BY position', (key,))]}

    @app.get('/api/member/lottery')
    def mine(round_id: str = Query(default='', max_length=64), member=Depends(member_session)):
        with db.connect() as con:
            balance = con.execute('SELECT balance FROM member_accounts WHERE id=?', (member['member_id'],)).fetchone()[0]
            rows = con.execute('''SELECT t.round_id,t.number,t.created,r.data,r.state,r.cancellation_reason,
                w.id win_id,w.position,w.status delivery_status,w.delivery_cipher
                FROM lottery_tickets t JOIN lottery_rounds r ON r.id=t.round_id
                LEFT JOIN lottery_wins w ON w.round_id=t.round_id AND w.number=t.number
                WHERE t.member_id=? AND (?='' OR t.round_id=?) ORDER BY t.created DESC,t.number DESC LIMIT 2000''',
                               (member['member_id'], round_id, round_id)).fetchall()
            entries = []
            for row in rows:
                cfg = json.loads(row['data'])
                visible = row['state'] == 'drawn' and now() >= cfg['reveal_at']
                entries.append({'round_id': row['round_id'], 'round_title': cfg['title'], 'prize_title': cfg['prize_title'],
                                'number': row['number'], 'created': row['created'],
                                'result': 'cancelled' if row['state'] == 'cancelled' else ('won' if row['win_id'] else 'not_won') if visible else 'pending',
                                'delivery_status': row['delivery_status'] if visible else None,
                                'delivery': db.decrypt(row['delivery_cipher']) if visible and row['win_id'] and row['delivery_cipher'] else '',
                                'instructions': cfg['instructions'] if visible and row['win_id'] else ''})
            return {'balance': balance, 'entries': entries}

    @app.post('/api/member/lottery/{key}/join')
    def join(key: str, spec: Join, member=Depends(member_session)):
        with db.connect(write=True) as con:
            require_active(con, member)
            row = load(con, key)
            cfg = json.loads(row['data'])
            prior = con.execute('SELECT * FROM lottery_purchases WHERE round_id=? AND member_id=? AND request_id=?', (key, member['member_id'], spec.request_id)).fetchone()
            if prior:
                if prior['quantity'] != spec.quantity or prior['cost'] != spec.quantity * spec.expected_points:
                    raise HTTPException(409, '请求标识已被其他参与操作使用')
                return {'ok': True, 'replayed': True, 'numbers': [r[0] for r in con.execute('SELECT number FROM lottery_tickets WHERE purchase_id=? ORDER BY number', (prior['id'],))]}
            if status(row) != 'open':
                raise HTTPException(409, '当前轮次未开放报名或已截止')
            if cfg['points'] != spec.expected_points:
                raise HTTPException(409, '参与积分已变化，请刷新后重新确认')
            owned = con.execute('SELECT COUNT(*) FROM lottery_tickets WHERE round_id=? AND member_id=?', (key, member['member_id'])).fetchone()[0]
            total = con.execute('SELECT COUNT(*) FROM lottery_tickets WHERE round_id=?', (key,)).fetchone()[0]
            if owned + spec.quantity > cfg['per_member_limit']:
                raise HTTPException(409, '已达到本轮每人参与次数上限')
            if total + spec.quantity > cfg['ticket_limit']:
                raise HTTPException(409, '本轮抽奖份额已满')
            purchase_id = ident()
            cost = spec.quantity * cfg['points']
            credit(con, member['member_id'], -cost, '抽奖参与 · ' + cfg['title'], 'lottery:' + purchase_id)
            con.execute('INSERT INTO lottery_purchases VALUES(?,?,?,?,?,?,?)', (purchase_id, key, member['member_id'], spec.request_id, spec.quantity, cost, now()))
            numbers = list(range(total + 1, total + spec.quantity + 1))
            con.executemany('INSERT INTO lottery_tickets VALUES(?,?,?,?,?)', [(key, number, member['member_id'], purchase_id, now()) for number in numbers])
            return {'ok': True, 'replayed': False, 'numbers': numbers, 'cost': cost}

    @app.get('/api/admin/lottery')
    def overview(round_id: str = Query(default='', max_length=64), user=Depends(admin_session)):
        with db.connect() as con:
            rows = [serialize(con, dict(row), True) for row in con.execute('SELECT * FROM lottery_rounds ORDER BY created DESC LIMIT 100')]
            selected = next((row for row in rows if row['id'] == round_id), rows[0] if rows else None)
            participants = []
            if selected:
                participants = [dict(row) for row in con.execute('''SELECT a.id,a.name,a.email,COUNT(*) tickets,MIN(t.created) joined_at
                    FROM lottery_tickets t JOIN member_accounts a ON a.id=t.member_id WHERE round_id=?
                    GROUP BY a.id ORDER BY joined_at DESC LIMIT 500''', (selected['id'],))]
            return {'rounds': rows, 'selected': selected, 'participants': participants}

    def save_spec(con, key, spec, created=False):
        data = spec.model_dump(exclude={'codes', 'version'})
        for field in ('opens_at', 'closes_at', 'draw_at', 'reveal_at'):
            data[field] = getattr(spec, field).timestamp()
        if spec.closes_at.timestamp() <= now():
            raise HTTPException(422, '报名截止时间必须在未来')
        if created:
            seed = secrets.token_hex(32)
            con.execute('INSERT INTO lottery_rounds(id,data,state,version,seed_cipher,commitment,created) VALUES(?,?,\'draft\',1,?,?,?)',
                        (key, json.dumps(data, ensure_ascii=False), db.encrypt(seed), hashlib.sha256(seed.encode()).hexdigest(), now()))
        else:
            row = load(con, key)
            if row['state'] != 'draft' or spec.version != row['version']:
                raise HTTPException(409, '只可编辑最新版本的草稿；发布后规则锁定')
            con.execute('UPDATE lottery_rounds SET data=?,version=version+1 WHERE id=?', (json.dumps(data, ensure_ascii=False), key))
        for value in spec.codes:
            fingerprint = hmac.new(secret, value.encode(), hashlib.sha256).hexdigest()
            if con.execute('SELECT 1 FROM lottery_rewards WHERE fingerprint=?', (fingerprint,)).fetchone() or con.execute('SELECT 1 FROM member_prize_codes WHERE code_hash=?', (fingerprint,)).fetchone():
                raise HTTPException(409, '有兑换码已在抽奖码库中，本次未保存')
            con.execute('INSERT INTO lottery_rewards VALUES(?,?,?,?,NULL)', (ident(), key, fingerprint, db.encrypt(value)))

    @app.post('/api/admin/lottery/rounds')
    def create(spec: RoundSpec, user=Depends(admin_session)):
        key = ident()
        with db.connect(write=True) as con:
            save_spec(con, key, spec, True)
            db.audit(user['username'], 'lottery_created', key, con)
        return {'id': key}

    @app.put('/api/admin/lottery/rounds/{key}')
    def update(key: str, spec: RoundSpec, user=Depends(admin_session)):
        with db.connect(write=True) as con:
            save_spec(con, key, spec)
            db.audit(user['username'], 'lottery_updated', key, con)
        return {'ok': True}

    @app.post('/api/admin/lottery/rounds/{key}/publish')
    def publish(key: str, spec: Command, user=Depends(admin_session)):
        with db.connect(write=True) as con:
            row = load(con, key)
            cfg = json.loads(row['data'])
            if row['state'] != 'draft' or row['version'] != spec.version:
                raise HTTPException(409, '请刷新后发布最新草稿')
            if cfg['closes_at'] <= now():
                raise HTTPException(409, '报名时间已过，请先编辑草稿')
            count = con.execute('SELECT COUNT(*) FROM lottery_rewards WHERE round_id=?', (key,)).fetchone()[0]
            if cfg['delivery_kind'] == 'code' and count < cfg['prize_count']:
                raise HTTPException(409, '自动发码奖品须先导入足量兑换码')
            con.execute("UPDATE lottery_rounds SET state='published',version=version+1 WHERE id=?", (key,))
            db.audit(user['username'], 'lottery_published', key, con)
        return {'ok': True}

    @app.post('/api/admin/lottery/rounds/{key}/draw')
    def draw_round(key: str, spec: Command, user=Depends(admin_session)):
        return draw(db, key, user['username'], spec.version)

    @app.post('/api/admin/lottery/rounds/{key}/cancel')
    def cancel(key: str, spec: Command, user=Depends(admin_session)):
        if len(spec.reason.strip()) < 2:
            raise HTTPException(422, '取消活动须填写原因')
        with db.connect(write=True) as con:
            row = load(con, key)
            if row['state'] == 'cancelled':
                return {'ok': True, 'already_cancelled': True}
            if row['state'] == 'drawn' or row['version'] != spec.version:
                raise HTTPException(409, '已开奖或轮次已更新，不能取消')
            cfg = json.loads(row['data'])
            for purchase in con.execute('SELECT * FROM lottery_purchases WHERE round_id=?', (key,)).fetchall():
                credit(con, purchase['member_id'], purchase['cost'], '抽奖取消退回 · ' + cfg['title'], 'lottery-refund:' + purchase['id'])
            con.execute("UPDATE lottery_rounds SET state='cancelled',cancellation_reason=?,version=version+1 WHERE id=?", (spec.reason.strip(), key))
            db.audit(user['username'], 'lottery_cancelled:' + spec.reason.strip(), key, con)
        return {'ok': True}

    @app.post('/api/admin/lottery/wins/{key}/fulfill')
    def fulfill(key: str, spec: Delivery, user=Depends(admin_session)):
        with db.connect(write=True) as con:
            win = con.execute('SELECT * FROM lottery_wins WHERE id=?', (key,)).fetchone()
            if not win or win['status'] != 'pending':
                raise HTTPException(409, '仅能发放待领取的中奖记录')
            con.execute("UPDATE lottery_wins SET status='delivered',delivery_cipher=?,delivered_at=? WHERE id=?", (db.encrypt(spec.delivery), now(), key))
            db.audit(user['username'], 'lottery_fulfilled', key, con)
        return {'ok': True}
