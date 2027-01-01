"""Public member accounts and transactionally recorded points, separate from admin access."""
from __future__ import annotations

import hashlib
import hmac
import ipaddress
import json
import secrets
from datetime import datetime, timedelta
from typing import Literal

from fastapi import Depends, HTTPException, Query, Request, Response
from pydantic import Field, field_validator

from . import mailing, ad_analytics, advertising, linuxsb, baipiao
from .core import TZ, digest, ident, now
from .models import StrictModel, web_url

COOKIE = 'modeltool_member_session'
RULES = {'welcome_points': 30, 'checkin_points': 10, 'invite_points': 20,
         'invite_daily_limit': 10, 'ad_points': 5, 'ad_daily_limit': 3,
         'test_points': 5, 'test_daily_limit': 3, 'profile_points': 10}


class PointCodeRedeem(StrictModel):
    code: str = Field(min_length=8, max_length=80, pattern=r'^[A-Za-z0-9_-]+$')

    @field_validator('code')
    @classmethod
    def normalized_code(cls, value):
        return value.strip().upper()


class PointCodeIssue(StrictModel):
    points: int = Field(ge=1, le=1000000)
    count: int = Field(default=1, ge=1, le=500)
    prefix: str = Field(default='MT', max_length=12, pattern=r'^[A-Za-z0-9_-]*$')

    @field_validator('prefix')
    @classmethod
    def normalized_prefix(cls, value):
        return value.strip().upper()


class PointCodeAction(StrictModel):
    action: Literal['view', 'copy', 'disable', 'enable', 'delete']
    ids: list[str] = Field(min_length=1, max_length=500)

    @field_validator('ids')
    @classmethod
    def unique_ids(cls, ids):
        if len(set(ids)) != len(ids) or any(not key or len(key) > 64 for key in ids):
            raise ValueError('请选择不重复的兑换码')
        return ids


def point_code_hint(code):
    prefix, _, tail = code.rpartition('-')
    head = prefix.rpartition('-')[0]
    return (head + '-' if head else '') + '••••••••-••••' + tail[-4:]


def upgrade_point_codes(db):
    with db.connect(write=True) as con:
        columns = {r['name'] for r in con.execute('PRAGMA table_info(member_point_codes)')}
        if 'disabled' not in columns:
            con.execute('ALTER TABLE member_point_codes ADD COLUMN disabled INTEGER NOT NULL DEFAULT 0')
        if 'batch_id' not in columns:
            con.execute("ALTER TABLE member_point_codes ADD COLUMN batch_id TEXT NOT NULL DEFAULT ''")
        if 'hint' not in columns:
            con.execute("ALTER TABLE member_point_codes ADD COLUMN hint TEXT NOT NULL DEFAULT ''")
        con.execute('CREATE INDEX IF NOT EXISTS member_point_batch ON member_point_codes(batch_id,created DESC)')
        # Older releases stored one timestamp per code. Group adjacent rows only for browsing.
        previous, last, size = None, 0, 0
        for row in con.execute("""SELECT id, cipher, points, created FROM member_point_codes
                                  WHERE batch_id='' ORDER BY created, rowid"""):
            hint = point_code_hint(db.decrypt(row['cipher']))
            group = (row['points'], hint[:-4])
            if group != previous or row['created'] - last > 1 or size >= 500:
                batch_id, size = 'old-' + ident(), 0
            previous, last, size = group, row['created'], size + 1
            con.execute('UPDATE member_point_codes SET batch_id=?,hint=? WHERE id=?',
                        (batch_id, hint, row['id']))


def mailbox_address(value):
    email=mailing.email_address(value).lower()
    local,domain=email.split('@')
    if domain in ('oauth.linux.sb', 'linuxsb.invalid'):
        raise ValueError('虚拟邮箱不能接收验证码，请使用 Linux.SB 登录')
    # Gmail aliases belong to the same verified mailbox and must not create new rewards.
    if domain in ('gmail.com','googlemail.com'):
        local=local.split('+',1)[0].replace('.','')
        if not local:raise ValueError('请输入有效的邮箱地址')
        email=local+'@gmail.com'
    return email


def source_address(request):
    address=request.client.host if request.client else 'unknown'
    try:
        ip=ipaddress.ip_address(address)
        address=str(ipaddress.ip_network(str(ip)+'/64',strict=False)) if ip.version==6 else str(ip)
    except ValueError:pass
    return digest(address)


class Email(StrictModel):
    email: str = Field(min_length=3, max_length=254)
    invite_code: str = Field(default='', max_length=24, pattern=r'^[a-f0-9]*$')

    @field_validator('email')
    @classmethod
    def normalized(cls, value):
        return mailbox_address(value)


class Verify(StrictModel):
    challenge: str = Field(min_length=24, max_length=64, pattern=r'^[a-f0-9]+$')
    code: str = Field(pattern=r'^\d{6}$')


class Redeem(StrictModel):
    prize_id: str = Field(min_length=1, max_length=64)
    request_id: str = Field(min_length=16, max_length=80, pattern=r'^[a-zA-Z0-9_-]+$')
    expected_cost: int | None = Field(default=None,ge=1,le=1000000)


class Prize(StrictModel):
    title: str = Field(min_length=1, max_length=80)
    description: str = Field(default='', max_length=350)
    category: str = Field(default='体验权益', min_length=1, max_length=30)
    cost: int = Field(ge=1, le=1000000)
    stock: int = Field(default=0, ge=0, le=100000)
    kind: Literal['code', 'manual'] = 'manual'
    enabled: bool = True
    tone: Literal['blue', 'purple', 'orange', 'green'] = 'blue'
    image: str = Field(default='', max_length=500)
    instructions: str = Field(default='', max_length=800)
    per_member_limit: int = Field(default=1, ge=1, le=100)
    order: int = Field(default=0, ge=-10000, le=10000)

    @field_validator('image')
    @classmethod
    def valid_image(cls, value):
        return web_url(value, image=True) if value else ''


class Codes(StrictModel):
    codes: list[str] = Field(min_length=1, max_length=200)

    @field_validator('codes')
    @classmethod
    def nonempty(cls, values):
        if any(not s.strip() or len(s) > 2000 or any(ord(c) < 32 for c in s) for s in values):
            raise ValueError('每个兑换码须为 1～2000 字符的单行内容')
        values = [s.strip() for s in values]
        if len(set(values)) != len(values):
            raise ValueError('本次导入包含重复兑换码')
        return values


class PrizeWrite(Prize):
    codes: list[str] = Field(default_factory=list, max_length=200)
    version: float | None = Field(default=None,ge=0)

    @field_validator('codes')
    @classmethod
    def valid_codes(cls, values):
        return Codes.nonempty(values)


class Profile(StrictModel):
    name: str = Field(min_length=2, max_length=30)
    bio: str = Field(default='', max_length=160)


class AccountEdit(Profile):
    enabled: bool
    reason: str = Field(min_length=2, max_length=200)


class TestStart(StrictModel):
    task_id: str = Field(min_length=8, max_length=80, pattern=r'^[a-zA-Z0-9_-]+$')
    kind: Literal['ability', 'logic', 'code', 'qa', 'candy', 'pelican', 'trace', 'basic']
    required_successes: int = Field(default=3,ge=1,le=1000)


class AdVisitStart(StrictModel):
    token: str = Field(min_length=20,max_length=2000)
    view_id: str = Field(pattern=r'^[a-zA-Z0-9_-]{16,80}$')
    automated: bool = False


class Fulfill(StrictModel):
    delivery: str = Field(min_length=1, max_length=1000)


class Rules(StrictModel):
    welcome_points: int = Field(ge=0, le=10000)
    checkin_points: int = Field(ge=1, le=1000)
    invite_points: int = Field(default=20, ge=0, le=1000)
    invite_daily_limit: int = Field(default=10, ge=1, le=100)
    ad_points: int = Field(default=2, ge=0, le=100)
    ad_daily_limit: int = Field(default=3, ge=1, le=20)
    test_points: int = Field(default=5, ge=0, le=100)
    test_daily_limit: int = Field(default=3, ge=1, le=20)
    profile_points: int = Field(default=10, ge=0, le=1000)


def credit(con, member_id, delta, reason, key):
    if con.execute('SELECT 1 FROM member_ledger WHERE member_id=? AND event_key=?', (member_id, key)).fetchone():
        return False
    if not con.execute('UPDATE member_accounts SET balance=balance+? WHERE id=? AND balance+?>=0', (delta, member_id, delta)).rowcount:
        raise HTTPException(409, '积分不足，请先签到或查看积分明细')
    balance = con.execute('SELECT balance FROM member_accounts WHERE id=?', (member_id,)).fetchone()[0]
    con.execute('INSERT INTO member_ledger VALUES(?,?,?,?,?,?,?)', (ident(), member_id, delta, balance, reason, key, now()))
    return True


def install(db):
    with db.connect(write=True) as con:
        con.executescript('''
            CREATE TABLE IF NOT EXISTS member_accounts (
                id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL COLLATE NOCASE, name TEXT NOT NULL,
                balance INTEGER NOT NULL DEFAULT 0 CHECK(balance>=0), enabled INTEGER NOT NULL DEFAULT 1,
                created REAL NOT NULL, last_login REAL NOT NULL
            );
            CREATE TABLE IF NOT EXISTS member_codes (
                id TEXT PRIMARY KEY, email TEXT NOT NULL, address TEXT NOT NULL, code_hash TEXT NOT NULL,
                created REAL NOT NULL, expires REAL NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, used INTEGER NOT NULL DEFAULT 0
            );
            CREATE INDEX IF NOT EXISTS member_codes_email ON member_codes(email,created);
            CREATE INDEX IF NOT EXISTS member_codes_address ON member_codes(address,created);
            CREATE TABLE IF NOT EXISTS member_sessions (
                token TEXT PRIMARY KEY, member_id TEXT NOT NULL, csrf TEXT NOT NULL, expires REAL NOT NULL
            );
            CREATE INDEX IF NOT EXISTS member_sessions_owner ON member_sessions(member_id);
            CREATE TABLE IF NOT EXISTS member_ledger (
                id TEXT PRIMARY KEY, member_id TEXT NOT NULL, delta INTEGER NOT NULL, balance INTEGER NOT NULL,
                reason TEXT NOT NULL, event_key TEXT NOT NULL, created REAL NOT NULL, UNIQUE(member_id,event_key)
            );
            CREATE INDEX IF NOT EXISTS member_ledger_owner ON member_ledger(member_id,created DESC);
            CREATE TABLE IF NOT EXISTS member_prizes (id TEXT PRIMARY KEY, data TEXT NOT NULL, updated REAL NOT NULL);
            CREATE TABLE IF NOT EXISTS member_prize_codes (
                id TEXT PRIMARY KEY, prize_id TEXT NOT NULL, code_hash TEXT UNIQUE NOT NULL,
                cipher TEXT NOT NULL, redemption_id TEXT UNIQUE
            );
            CREATE INDEX IF NOT EXISTS member_prize_codes_stock ON member_prize_codes(prize_id,redemption_id);
            CREATE TABLE IF NOT EXISTS member_redemptions (
                id TEXT PRIMARY KEY, member_id TEXT NOT NULL, prize_id TEXT NOT NULL, title TEXT NOT NULL,
                cost INTEGER NOT NULL, status TEXT NOT NULL, delivery_cipher TEXT NOT NULL,
                instructions TEXT NOT NULL, request_id TEXT NOT NULL, created REAL NOT NULL,
                UNIQUE(member_id,request_id)
            );
            CREATE INDEX IF NOT EXISTS member_redemptions_owner ON member_redemptions(member_id,created DESC);
            CREATE TABLE IF NOT EXISTS member_invites (
                id TEXT PRIMARY KEY, inviter_id TEXT NOT NULL, invitee_id TEXT NOT NULL UNIQUE,
                points INTEGER NOT NULL, status TEXT NOT NULL, day TEXT NOT NULL, created REAL NOT NULL
            );
            CREATE INDEX IF NOT EXISTS member_invites_owner ON member_invites(inviter_id,day);
            CREATE TABLE IF NOT EXISTS member_profiles (member_id TEXT PRIMARY KEY, bio TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS member_tests (
                id TEXT PRIMARY KEY, member_id TEXT NOT NULL, task_id TEXT NOT NULL, kind TEXT NOT NULL,
                successes INTEGER NOT NULL DEFAULT 0, created REAL NOT NULL, completed REAL,
                UNIQUE(member_id,task_id)
            );
            CREATE INDEX IF NOT EXISTS member_tests_owner ON member_tests(member_id,created);
            CREATE TABLE IF NOT EXISTS member_ad_visits (
                id TEXT PRIMARY KEY, member_id TEXT NOT NULL, ad_id TEXT NOT NULL, day TEXT NOT NULL,
                created REAL NOT NULL, expires REAL NOT NULL, departed REAL, completed REAL,
                points INTEGER NOT NULL DEFAULT 0, UNIQUE(member_id,ad_id,day)
            );
            CREATE INDEX IF NOT EXISTS member_ad_visits_created ON member_ad_visits(created);
            CREATE TABLE IF NOT EXISTS member_point_codes (
                id TEXT PRIMARY KEY, code_hash TEXT UNIQUE NOT NULL, cipher TEXT NOT NULL,
                points INTEGER NOT NULL CHECK(points>0), created REAL NOT NULL,
                used_by TEXT, used_at REAL, disabled INTEGER NOT NULL DEFAULT 0,
                batch_id TEXT NOT NULL DEFAULT '', hint TEXT NOT NULL DEFAULT ''
            );
            CREATE INDEX IF NOT EXISTS member_point_codes_created ON member_point_codes(created DESC);
        ''')
        if 'invite_code' not in {r['name'] for r in con.execute('PRAGMA table_info(member_codes)')}:
            con.execute("ALTER TABLE member_codes ADD COLUMN invite_code TEXT NOT NULL DEFAULT ''")
        if 'required_successes' not in {r['name'] for r in con.execute('PRAGMA table_info(member_tests)')}:
            con.execute('ALTER TABLE member_tests ADD COLUMN required_successes INTEGER NOT NULL DEFAULT 3')
    upgrade_point_codes(db)


def reward_rules(db, con):
    return RULES | (db.get('member_settings', 'rules', con) or {})


def daily_reward(db, con, member_id, category, event_id, reason):
    """Called only after server validation; journal uniqueness and daily cap are atomic."""
    settings = reward_rules(db, con)
    points = settings[category+'_points']
    if not points or not con.execute('SELECT 1 FROM member_accounts WHERE id=? AND enabled=1', (member_id,)).fetchone():
        return 0
    prefix = category+':'+datetime.now(TZ).date().isoformat()+':'
    if con.execute('SELECT COUNT(*) FROM member_ledger WHERE member_id=? AND event_key LIKE ?', (member_id,prefix+'%')).fetchone()[0] >= settings[category+'_daily_limit']:
        return 0
    return points if credit(con, member_id, points, reason, prefix+event_id) else 0


def forward_owner(db, request):
    token = request.cookies.get(COOKIE)
    if token:
        with db.connect() as con:
            member = con.execute("SELECT member_id FROM member_sessions WHERE token=? AND expires>?",
                                 (digest(token), now())).fetchone()
        if member:
            return "member:" + str(member[0])
    return "guest:" + digest(request.client.host if request.client else "unknown")


def test_observer(db, request):
    """Only a live, owner-bound ticket can observe successful upstream responses."""
    ticket = request.headers.get('x-member-test', '')
    if not ticket or len(ticket)>64:
        return None
    with db.connect() as con:
        row=con.execute('''SELECT t.id FROM member_tests t JOIN member_sessions s ON s.member_id=t.member_id
            JOIN member_accounts a ON a.id=t.member_id WHERE t.id=? AND s.token=? AND s.expires>?
            AND a.enabled=1 AND t.completed IS NULL AND t.created>?''',
            (ticket,digest(request.cookies.get(COOKIE,'')),now(),now()-7200)).fetchone()
    if not row:
        return None
    def observed():
        with db.connect(write=True) as con:
            con.execute('UPDATE member_tests SET successes=successes+1 WHERE id=? AND completed IS NULL',(ticket,))
    return observed


def register(app, db, admin_session, mail_sender=None):
    install(db)
    secret = (db.directory / 'encryption.key').read_bytes()

    def code_hash(challenge, code):
        return hmac.new(secret, (challenge + ':' + code).encode(), hashlib.sha256).hexdigest()

    def rules(con=None):
        return RULES | (db.get('member_settings', 'rules', con) or {})

    def import_codes(con, key, codes):
        for code in codes:
            fingerprint=hmac.new(secret,code.encode(),hashlib.sha256).hexdigest()
            if con.execute('SELECT 1 FROM member_prize_codes WHERE code_hash=?',(fingerprint,)).fetchone():
                raise HTTPException(409,'有兑换码已导入，本次未保存')
            if con.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='lottery_rewards'").fetchone() and con.execute('SELECT 1 FROM lottery_rewards WHERE fingerprint=?',(fingerprint,)).fetchone():
                raise HTTPException(409,'有兑换码已用于抽奖奖池，本次未保存')
            con.execute('INSERT INTO member_prize_codes VALUES(?,?,?,?,NULL)',(ident(),key,fingerprint,db.encrypt(code)))

    def point_code_hash(code):
        return hmac.new(secret, ('points:' + code).encode(), hashlib.sha256).hexdigest()

    def new_point_code(prefix):
        head = (prefix + '-') if prefix else ''
        return head + '-'.join([secrets.token_hex(4).upper(), secrets.token_hex(4).upper()])

    def session(request: Request):
        with db.connect() as con:
            row = con.execute('''SELECT s.token,s.csrf,s.member_id,a.email,a.name,a.balance,a.created
                FROM member_sessions s JOIN member_accounts a ON a.id=s.member_id
                WHERE s.token=? AND s.expires>? AND a.enabled=1''', (digest(request.cookies.get(COOKIE, '')), now())).fetchone()
        if not row:
            raise HTTPException(401, '请先登录后领取积分或兑换奖品')
        if request.method not in ('GET', 'HEAD') and not secrets.compare_digest(request.headers.get('x-member-csrf', '').encode(), row['csrf'].encode()):
            raise HTTPException(403, '登录校验已失效，请刷新页面')
        return dict(row)

    def require_active(con, member):
        if not con.execute('''SELECT 1 FROM member_sessions s JOIN member_accounts a ON a.id=s.member_id
            WHERE s.token=? AND s.member_id=? AND s.expires>? AND a.enabled=1''',
            (member['token'],member['member_id'],now())).fetchone():
            raise HTTPException(401,'登录已失效，请重新登录')

    def account(row):
        email = row['email'].split('@')
        return {'id':row.get('member_id', row.get('id')), 'name':row['name'],
                'email':email[0][:2]+'***@'+email[1], 'balance':row['balance'], 'created':row['created']}

    def prizes(con, admin=False):
        result = []
        for row in con.execute('SELECT id,data,updated FROM member_prizes ORDER BY json_extract(data,\'$.order\'),updated DESC'):
            prize = json.loads(row['data'])
            if prize.get('deleted') or (not admin and not prize['enabled']):
                continue
            if prize['kind'] == 'code':
                prize['stock'] = con.execute('SELECT COUNT(*) FROM member_prize_codes WHERE prize_id=? AND redemption_id IS NULL', (row['id'],)).fetchone()[0]
                if admin:
                    prize['used_codes'] = con.execute('SELECT COUNT(*) FROM member_prize_codes WHERE prize_id=? AND redemption_id IS NOT NULL',(row['id'],)).fetchone()[0]
            result.append(prize | {'id':row['id'],'version':row['updated']})
        return result

    def redemption(row):
        return {k:row[k] for k in ('id','prize_id','title','cost','status','instructions','created')} | {
            'delivery':db.decrypt(row['delivery_cipher']) if row['delivery_cipher'] else ''}

    @app.post('/api/member/code')
    def send_code(spec: Email, request: Request):
        settings = mailing.config(db)
        if mail_sender is None and not settings['enabled']:
            raise HTTPException(503, '邮箱登录暂未开放，请稍后再试')
        current = now()
        address = source_address(request)
        challenge, code = ident(), str(secrets.randbelow(1000000)).zfill(6)
        with db.connect(write=True) as con:
            if spec.invite_code and not con.execute('SELECT 1 FROM member_accounts WHERE id=? AND enabled=1',(spec.invite_code,)).fetchone():
                raise HTTPException(400, '邀请链接已失效，请使用正常登录入口')
            con.execute('DELETE FROM member_codes WHERE created<?', (current-86400,))
            if con.execute('SELECT COUNT(*) FROM member_codes WHERE created>?',(current-3600,)).fetchone()[0]>=120 or con.execute('SELECT COUNT(*) FROM member_codes').fetchone()[0]>=1000:
                raise HTTPException(429,'验证码发送较多，请稍后再试')
            last = con.execute('SELECT MAX(created) FROM member_codes WHERE email=?', (spec.email,)).fetchone()[0]
            if last is not None and current-last < 60:
                raise HTTPException(429, '验证码已发送，请 60 秒后再试')
            if con.execute('SELECT COUNT(*) FROM member_codes WHERE address=? AND created>?', (address,current-3600)).fetchone()[0] >= 12 or con.execute('SELECT COUNT(*) FROM member_codes WHERE email=? AND created>?', (spec.email,current-3600)).fetchone()[0] >= 6:
                raise HTTPException(429, '发送过于频繁，请一小时后再试')
            con.execute('UPDATE member_codes SET used=1 WHERE email=?', (spec.email,))
            con.execute('INSERT INTO member_codes(id,email,address,code_hash,created,expires,attempts,used,invite_code) VALUES(?,?,?,?,?,?,0,0,?)', (challenge,spec.email,address,code_hash(challenge,code),current,current+600,spec.invite_code))
        payload = {'recipient':spec.email, 'subject':'ModelTool 登录验证码',
                   'body':f'你的登录验证码是：{code}\n\n10 分钟内有效。首次验证将自动创建账号。请勿将验证码提供给他人。\n如果不是你本人操作，请忽略本邮件。'}
        try:
            if mail_sender is not None:
                mail_sender(payload)
            else:
                mailing.send_email(db, settings, payload, challenge)
        except Exception:
            with db.connect(write=True) as con:
                con.execute('UPDATE member_codes SET used=1 WHERE id=?', (challenge,))
            raise HTTPException(503, '验证码发送失败，请稍后重试') from None
        return {'challenge':challenge, 'expires_in':600, 'retry_after':60}

    def create_member(con, email, inviter, name=''):
        member_id, current = ident(), now()
        con.execute('INSERT INTO member_accounts VALUES(?,?,?,0,1,?,?)',
                    (member_id, email, name or '用户 '+member_id[-4:].upper(), current, current))
        credit(con, member_id, rules(con)['welcome_points'], '新朋友见面礼', 'welcome')
        if inviter and con.execute('SELECT 1 FROM member_accounts WHERE id=? AND enabled=1',(inviter,)).fetchone():
            earned = daily_reward(db, con, inviter, 'invite', member_id, '邀请好友注册')
            con.execute('INSERT INTO member_invites VALUES(?,?,?,?,?,?,?)',
                        (ident(),inviter,member_id,earned,'rewarded' if earned else 'daily_limit',datetime.now(TZ).date().isoformat(),current))
        return member_id

    def issue_session(con, member_id, old_token, request, response):
        token, csrf, current = secrets.token_urlsafe(40), secrets.token_urlsafe(32), now()
        con.execute('UPDATE member_accounts SET last_login=? WHERE id=?', (current, member_id))
        con.execute('DELETE FROM member_sessions WHERE expires<=?', (current,))
        con.execute('DELETE FROM member_sessions WHERE token=?', (old_token,))
        con.execute('INSERT INTO member_sessions VALUES(?,?,?,?)', (digest(token),member_id,csrf,current+30*86400))
        response.set_cookie(COOKIE, token, httponly=True, secure=request.url.scheme=='https',
                            samesite='strict', max_age=30*86400, path='/')
        return csrf

    sb_login = linuxsb.register(app, db, session, require_active, create_member, issue_session, source_address, COOKIE)
    bp_login = baipiao.register(app, db, session, require_active, create_member, issue_session, source_address, COOKIE)

    app.add_api_route(baipiao.CALLBACK, bp_login.callback, methods=['GET'], name='baipiao_callback')

    @app.get(linuxsb.CALLBACK)
    def linuxsb_callback(request: Request):
        # Only a local Baipiao flow has this path-scoped browser cookie. Each handler
        # still verifies the stored provider, redirect URI, state and issuer itself.
        state = request.query_params.get('state', '')
        if (bp_login.callback_path == linuxsb.CALLBACK and bp_login.enabled(request)
                and bp_login.cookie_prefix + state in request.cookies):
            return bp_login.callback(request)
        return sb_login.callback(request)

    @app.post('/api/member/verify')
    def verify(spec: Verify, request: Request, response: Response):
        current = now()
        error = None
        with db.connect(write=True) as con:
            row = con.execute('SELECT * FROM member_codes WHERE id=?', (spec.challenge,)).fetchone()
            if not row or row['used'] or row['expires'] <= current or row['attempts'] >= 5:
                error = '验证码已失效，请重新获取'
            elif not secrets.compare_digest(row['code_hash'], code_hash(spec.challenge, spec.code)):
                con.execute('UPDATE member_codes SET attempts=attempts+1 WHERE id=?', (spec.challenge,))
                error = '验证码不正确，请核对邮件'
            else:
                member = con.execute('SELECT * FROM member_accounts WHERE email=?', (row['email'],)).fetchone()
                if member and not member['enabled']:
                    error = '账号暂不可用，请联系管理员'
                else:
                    con.execute('UPDATE member_codes SET used=1 WHERE id=?', (spec.challenge,))
                    member_id = member['id'] if member else create_member(con, row['email'], row['invite_code'])
                    csrf = issue_session(con, member_id, digest(request.cookies.get(COOKIE,'')), request, response)
                    member = dict(con.execute('SELECT * FROM member_accounts WHERE id=?', (member_id,)).fetchone())
        if error:
            raise HTTPException(400, error)
        return {'authenticated':True,'member':account(member),'csrf':csrf}

    @app.get('/api/member/session')
    def auth_state(request: Request):
        try:
            member = session(request)
        except HTTPException:
            return {'authenticated':False}
        return {'authenticated':True,'member':account(member),'csrf':member['csrf']}

    @app.post('/api/member/logout')
    def logout(response: Response, member=Depends(session)):
        with db.connect(write=True) as con:
            con.execute('DELETE FROM member_sessions WHERE token=?', (member['token'],))
        response.delete_cookie(COOKIE, path='/')
        return {'ok':True}

    @app.get('/api/member/catalog')
    def catalog(request: Request):
        with db.connect() as con:
            return {'prizes':prizes(con), 'rules':rules(con), 'linuxsb':sb_login.enabled(request),
                    'baipiao':bp_login.enabled(request)}

    @app.get('/api/member/center')
    def center(member=Depends(session)):
        today = datetime.now(TZ).date()
        days = [(today-timedelta(days=offset)).isoformat() for offset in range(6,-1,-1)]
        with db.connect() as con:
            row = dict(con.execute('SELECT * FROM member_accounts WHERE id=?', (member['member_id'],)).fetchone())
            ledger = [dict(r) for r in con.execute('SELECT id,delta,balance,reason,created FROM member_ledger WHERE member_id=? ORDER BY created DESC,id DESC LIMIT 50', (member['member_id'],))]
            dates = {r[0].split(':',1)[1] for r in con.execute('SELECT event_key FROM member_ledger WHERE member_id=? AND event_key LIKE ? ORDER BY created DESC LIMIT 366', (member['member_id'],'checkin:%'))}
            orders = [redemption(r) for r in con.execute('SELECT * FROM member_redemptions WHERE member_id=? ORDER BY created DESC,id DESC LIMIT 50', (member['member_id'],))]
            totals = con.execute('SELECT COALESCE(SUM(CASE WHEN delta>0 THEN delta ELSE 0 END),0),COALESCE(SUM(CASE WHEN delta<0 THEN -delta ELSE 0 END),0) FROM member_ledger WHERE member_id=?', (member['member_id'],)).fetchone()
            invitations=[dict(r) for r in con.execute('''SELECT i.id,i.points,i.status,i.created,a.name,a.email FROM member_invites i
                JOIN member_accounts a ON a.id=i.invitee_id WHERE i.inviter_id=? ORDER BY i.created DESC LIMIT 50''',(member['member_id'],))]
            for invitation in invitations:
                local,domain=invitation['email'].split('@')
                invitation['email']=local[:2]+'***@'+domain
            invite_total=con.execute('SELECT COUNT(*),COALESCE(SUM(points),0) FROM member_invites WHERE inviter_id=?',(member['member_id'],)).fetchone()
            profile=con.execute('SELECT bio FROM member_profiles WHERE member_id=?',(member['member_id'],)).fetchone()
            progress={kind:con.execute('SELECT COUNT(*) FROM member_ledger WHERE member_id=? AND event_key LIKE ?',
                (member['member_id'],kind+':'+today.isoformat()+':%')).fetchone()[0] for kind in ('ad','test','invite')}
            profile_done=bool(con.execute('SELECT 1 FROM member_ledger WHERE member_id=? AND event_key=?',(member['member_id'],'profile')).fetchone())
            linked = con.execute('SELECT nickname,picture FROM member_linuxsb WHERE member_id=?', (member['member_id'],)).fetchone()
            bp = con.execute('SELECT nickname,picture FROM member_baipiao WHERE member_id=?', (member['member_id'],)).fetchone()
        return {'linuxsb':dict(linked) if linked else None, 'baipiao':dict(bp) if bp else None,
                'member':account(row), 'ledger':ledger, 'redemptions':orders, 'earned':totals[0], 'spent':totals[1],
                'profile':{'name':row['name'],'bio':profile[0] if profile else ''}, 'profile_rewarded':profile_done,
                'invite_code':member['member_id'],'invitations':invitations,'invite_total':invite_total[0],'invite_earned':invite_total[1],
                'progress':progress,
                'today':today.isoformat(), 'checked_in':today.isoformat() in dates,
                'week':[{'date':d,'checked_in':d in dates} for d in days]}

    @app.put('/api/member/profile')
    def update_profile(spec: Profile, member=Depends(session)):
        with db.connect(write=True) as con:
            require_active(con,member)
            con.execute('UPDATE member_accounts SET name=? WHERE id=?',(spec.name,member['member_id']))
            con.execute('INSERT INTO member_profiles VALUES(?,?) ON CONFLICT(member_id) DO UPDATE SET bio=excluded.bio',(member['member_id'],spec.bio))
            points=rules(con)['profile_points']
            added=credit(con,member['member_id'],points,'完善个人资料','profile') if points and spec.bio else False
        return {'ok':True,'points':points if added else 0}

    @app.post('/api/member/tests/start')
    def start_test(spec: TestStart, member=Depends(session)):
        with db.connect(write=True) as con:
            require_active(con,member)
            minimum=1 if spec.kind=='pelican' else 3
            required=max(minimum,spec.required_successes)
            prior=con.execute('SELECT * FROM member_tests WHERE member_id=? AND task_id=?',(member['member_id'],spec.task_id)).fetchone()
            if prior:
                if prior['created']<now()-7200 or prior['completed']:
                    raise HTTPException(409,'本次测试凭据已结束，请重新发起测试')
                if prior['kind']!=spec.kind or prior['required_successes']!=required:
                    raise HTTPException(409,'本次测试计划已绑定，不能降低完成要求')
                return {'id':prior['id']}
            if con.execute('SELECT COUNT(*) FROM member_tests WHERE member_id=? AND created>?',(member['member_id'],now()-3600)).fetchone()[0]>=30:
                raise HTTPException(429,'积分测试凭据申请过于频繁，检测仍可正常使用')
            key=ident()
            con.execute('INSERT INTO member_tests(id,member_id,task_id,kind,created,required_successes) VALUES(?,?,?,?,?,?)',(key,member['member_id'],spec.task_id,spec.kind,now(),required))
        return {'id':key}

    @app.post('/api/member/tests/{key}/complete')
    def complete_test(key: str, member=Depends(session)):
        with db.connect(write=True) as con:
            require_active(con,member)
            row=con.execute('SELECT * FROM member_tests WHERE id=? AND member_id=?',(key,member['member_id'])).fetchone()
            if not row or row['created']<now()-7200:
                raise HTTPException(404,'测试积分凭据已失效')
            if row['completed']:
                return {'points':0,'completed':True}
            if row['successes']<row['required_successes']:
                raise HTTPException(409,'有效接口响应不足，未发放测试积分')
            points=daily_reward(db,con,member['member_id'],'test',key,'完成一次测试')
            con.execute('UPDATE member_tests SET completed=? WHERE id=?',(now(),key))
        return {'points':points,'completed':True}

    @app.post('/api/member/checkin')
    def checkin(member=Depends(session)):
        date = datetime.now(TZ).date().isoformat()
        with db.connect(write=True) as con:
            require_active(con,member)
            points = rules(con)['checkin_points']
            added = credit(con, member['member_id'], points, '每日签到', 'checkin:'+date)
            balance = con.execute('SELECT balance FROM member_accounts WHERE id=?', (member['member_id'],)).fetchone()[0]
        return {'credited':added,'points':points if added else 0,'balance':balance}

    @app.post('/api/member/ad-visits/start')
    def start_ad_visit(spec: AdVisitStart, request: Request, member=Depends(session)):
        if request.headers.get('origin')!=str(request.base_url).rstrip('/'):
            raise HTTPException(403,'不允许跨站提交')
        with db.connect(write=True) as con:
            require_active(con,member)
            ticket,ad=ad_analytics.validate_ticket(db,con,request,spec.token,'/points.html')
            traffic=ad_analytics.record_click(db,con,request,ticket,spec.view_id,spec.automated)
            if traffic!='clean':
                return {'eligible':False,'message':'本次访问不参与积分奖励'}
            current=now();today=datetime.now(TZ).date().isoformat();settings=rules(con)
            if not settings['ad_points']:
                return {'eligible':False,'message':'赞助浏览奖励暂未开放'}
            prefix='ad:'+today+':'
            if con.execute('SELECT 1 FROM member_ledger WHERE member_id=? AND event_key=?',(member['member_id'],prefix+ad['id'])).fetchone():
                return {'eligible':False,'message':'今天已领取过这位赞助商的奖励'}
            if con.execute('SELECT COUNT(*) FROM member_ledger WHERE member_id=? AND event_key LIKE ?',(member['member_id'],prefix+'%')).fetchone()[0]>=settings['ad_daily_limit']:
                return {'eligible':False,'message':'今天的赞助浏览奖励已领完'}
            con.execute('DELETE FROM member_ad_visits WHERE created<?',(current-7*86400,))
            con.execute('DELETE FROM member_ad_visits WHERE member_id=? AND ad_id=? AND day=?',(member['member_id'],ad['id'],today))
            key=ident()
            con.execute('INSERT INTO member_ad_visits(id,member_id,ad_id,day,created,expires) VALUES(?,?,?,?,?,?)',(key,member['member_id'],ad['id'],today,current,current+1800))
        return {'eligible':True,'id':key,'minimum_seconds':3,'expires':current+1800}

    def owned_visit(con,key,member):
        require_active(con,member)
        row=con.execute('SELECT * FROM member_ad_visits WHERE id=? AND member_id=?',(key,member['member_id'])).fetchone()
        if not row or row['expires']<=now() or row['day']!=datetime.now(TZ).date().isoformat():
            raise HTTPException(409,'本次浏览任务已失效，请重新打开赞助内容')
        return row

    @app.post('/api/member/ad-visits/{key}/leave')
    def leave_ad_visit(key: str, member=Depends(session)):
        with db.connect(write=True) as con:
            row=owned_visit(con,key,member)
            if row['completed'] is not None:
                return {'ok':True,'completed':True}
            if row['departed'] is None:
                con.execute('UPDATE member_ad_visits SET departed=? WHERE id=?',(now(),key))
        return {'ok':True,'completed':False}

    @app.post('/api/member/ad-visits/{key}/return')
    def return_ad_visit(key: str, member=Depends(session)):
        with db.connect(write=True) as con:
            row=owned_visit(con,key,member)
            if row['completed'] is not None:
                return {'qualified':bool(row['points']),'points':0,'already_completed':True}
            if row['departed'] is None:
                raise HTTPException(409,'尚未记录离开本站，暂不发放积分')
            current=now()
            if current-row['departed']<3:
                con.execute('UPDATE member_ad_visits SET completed=? WHERE id=?',(current,key))
                return {'qualified':False,'points':0,'message':'离开本站不足 3 秒，本次未获得积分，请重新浏览'}
            ad=db.get('ads',row['ad_id'],con)
            if not ad or not ad.get('enabled') or ad.get('booking_status','published')!='published':
                raise HTTPException(409,'赞助内容已失效，本次未发放积分')
            start,end=advertising.bounds(ad)
            if not start<=current<end:
                raise HTTPException(409,'赞助内容已失效，本次未发放积分')
            points=daily_reward(db,con,member['member_id'],'ad',row['ad_id'],'浏览赞助内容')
            con.execute('UPDATE member_ad_visits SET completed=?,points=? WHERE id=?',(current,points,key))
        return {'qualified':True,'points':points,'message':'浏览完成，奖励已入账' if points else '本次浏览已完成，今日奖励次数已用完'}

    @app.post('/api/member/redeem')
    def redeem(spec: Redeem, member=Depends(session)):
        with db.connect(write=True) as con:
            require_active(con,member)
            previous = con.execute('SELECT * FROM member_redemptions WHERE member_id=? AND request_id=?', (member['member_id'],spec.request_id)).fetchone()
            if previous:
                if previous['prize_id'] != spec.prize_id:
                    raise HTTPException(409, '本次兑换标识已使用，请刷新后重试')
                return redemption(previous)
            row = con.execute('SELECT data FROM member_prizes WHERE id=?', (spec.prize_id,)).fetchone()
            if not row or (prize := json.loads(row[0])).get('deleted') or not prize['enabled']:
                raise HTTPException(404, '奖品已下架，请选择其他奖品')
            if spec.expected_cost is not None and spec.expected_cost!=prize['cost']:
                raise HTTPException(409,'奖品所需积分已变更，请刷新后重新确认兑换')
            count = con.execute("SELECT COUNT(*) FROM member_redemptions WHERE member_id=? AND prize_id=? AND status!='cancelled'", (member['member_id'],spec.prize_id)).fetchone()[0]
            if count >= prize['per_member_limit']:
                raise HTTPException(409, '已达到此奖品的个人兑换上限')
            code = con.execute('SELECT * FROM member_prize_codes WHERE prize_id=? AND redemption_id IS NULL LIMIT 1', (spec.prize_id,)).fetchone() if prize['kind']=='code' else None
            if (prize['kind']=='code' and not code) or (prize['kind']=='manual' and prize['stock']<=0):
                raise HTTPException(409, '奖品已兑完，请选择其他奖品')
            key = ident()
            credit(con, member['member_id'], -prize['cost'], '兑换 · '+prize['title'], 'redeem:'+key)
            if code:
                con.execute('UPDATE member_prize_codes SET redemption_id=? WHERE id=?', (key,code['id']))
            else:
                prize['stock'] -= 1
                con.execute('UPDATE member_prizes SET data=?,updated=? WHERE id=?', (json.dumps(prize,ensure_ascii=False),now(),spec.prize_id))
            con.execute('INSERT INTO member_redemptions VALUES(?,?,?,?,?,?,?,?,?,?)',
                        (key,member['member_id'],spec.prize_id,prize['title'],prize['cost'],'delivered' if code else 'pending',code['cipher'] if code else '',prize['instructions'],spec.request_id,now()))
            return redemption(con.execute('SELECT * FROM member_redemptions WHERE id=?', (key,)).fetchone())

    @app.post('/api/member/points/redeem')
    def redeem_point_code(spec: PointCodeRedeem, member=Depends(session)):
        with db.connect(write=True) as con:
            require_active(con, member)
            row = con.execute('SELECT * FROM member_point_codes WHERE code_hash=?', (point_code_hash(spec.code),)).fetchone()
            if not row or row['disabled']:
                raise HTTPException(404, '积分兑换码不存在或已失效')
            if row['used_by']:
                raise HTTPException(409, '这个积分兑换码已经使用过了')
            current = now()
            updated = con.execute('UPDATE member_point_codes SET used_by=?,used_at=? WHERE id=? AND used_by IS NULL AND disabled=0',
                                  (member['member_id'], current, row['id'])).rowcount
            if not updated:
                raise HTTPException(409, '这个积分兑换码已经使用过了')
            credit(con, member['member_id'], row['points'], '兑换积分码', 'point-code:' + row['id'])
            balance = con.execute('SELECT balance FROM member_accounts WHERE id=?', (member['member_id'],)).fetchone()[0]
        return {'ok': True, 'points': row['points'], 'balance': balance}

    @app.post('/api/admin/members/point-codes')
    def issue_point_codes(spec: PointCodeIssue, user=Depends(admin_session)):
        generated = []
        batch_id = ident()
        with db.connect(write=True) as con:
            created = now()
            for _ in range(spec.count):
                for _attempt in range(10):
                    code = new_point_code(spec.prefix)
                    if not con.execute('SELECT 1 FROM member_point_codes WHERE code_hash=?', (point_code_hash(code),)).fetchone():
                        break
                else:
                    raise HTTPException(500, '生成积分兑换码失败，请稍后重试')
                con.execute('INSERT INTO member_point_codes(id,code_hash,cipher,points,created,batch_id,hint) VALUES(?,?,?,?,?,?,?)',
                            (ident(), point_code_hash(code), db.encrypt(code), spec.points, created, batch_id, point_code_hint(code)))
                generated.append(code)
            db.audit(user['username'], 'member_point_codes_issued', f'{spec.points}x{spec.count}', con)
        return {'ok': True, 'points': spec.points, 'count': len(generated), 'codes': generated, 'batch_id': batch_id}

    @app.get('/api/admin/members/point-codes')
    def list_point_codes(status: Literal['all','unused','used','disabled'] = 'all',
                         batch_id: str = Query(default='', max_length=64), q: str = Query(default='', max_length=100),
                         page: int = Query(default=1, ge=1, le=100000), page_size: int = Query(default=50, ge=1, le=200),
                         user=Depends(admin_session)):
        filters = {'all': '1', 'unused': 'c.used_by IS NULL AND c.disabled=0',
                   'used': 'c.used_by IS NOT NULL', 'disabled': 'c.disabled=1'}
        where, args = ' WHERE 1', []
        account = ' LEFT JOIN member_accounts a ON a.id=c.used_by'
        if batch_id:
            where += ' AND c.batch_id=?'
            args.append(batch_id)
        if q.strip():
            where += """ AND (instr(c.hint,upper(?)) OR instr(lower(a.email),lower(?))
                         OR instr(lower(a.name),lower(?)) OR CAST(c.points AS TEXT)=?)"""
            args.extend([q.strip()] * 4)
        with db.connect() as con:
            con.execute('BEGIN')
            counts = dict(con.execute("""SELECT COUNT(*) AS 'all', COUNT(c.used_by) AS used,
                                      COUNT(CASE WHEN c.disabled=1 THEN 1 END) AS disabled
                                      FROM member_point_codes c""" + (account if q.strip() else '') + where, args).fetchone())
            counts['unused'] = counts['all'] - counts['used'] - counts['disabled']
            total = counts[status]
            page = min(page, max(1, (total + page_size - 1) // page_size))
            rows = [dict(row) for row in con.execute("""SELECT c.id,c.points,c.created,c.batch_id,c.used_by,c.used_at,
                c.disabled,c.hint AS code,a.name AS member_name,a.email AS member_email FROM member_point_codes c"""
                + account + where + ' AND ' + filters[status] + ' ORDER BY c.created DESC,c.rowid LIMIT ? OFFSET ?',
                [*args, page_size, (page - 1) * page_size])]
            for row in rows:
                row['used'] = row['used_by'] is not None
                row['status'] = 'used' if row['used'] else 'disabled' if row['disabled'] else 'unused'
            batches = [dict(row) for row in con.execute("""SELECT batch_id,MAX(created) AS created,points,
                COUNT(*) AS size,COUNT(CASE WHEN used_by IS NULL AND disabled=0 THEN 1 END) AS unused
                FROM member_point_codes GROUP BY batch_id ORDER BY batch_id=? DESC,created DESC LIMIT 100""", (batch_id,))]
        return {'items': rows, 'counts': counts, 'batches': batches, 'total': total, 'page': page, 'page_size': page_size}

    @app.post('/api/admin/members/point-codes/actions')
    def manage_point_codes(spec: PointCodeAction, user=Depends(admin_session)):
        action, ids = spec.action, spec.ids
        marks = ','.join('?' for _ in ids)
        with db.connect(write=True) as con:
            rows = {r['id']: r for r in con.execute(
                f'SELECT id,cipher,used_by,disabled FROM member_point_codes WHERE id IN ({marks})', ids)}
            if len(rows) != len(ids):
                raise HTTPException(409, '部分兑换码已被删除，请刷新后重试')
            if action == 'view' and len(ids) != 1:
                raise HTTPException(422, '一次只能查看一个兑换码')
            if action != 'view' and any(r['used_by'] is not None for r in rows.values()):
                raise HTTPException(409, '已使用的兑换码仅可查看，请刷新后重新选择')
            if action in ('disable', 'enable', 'copy') and any(bool(r['disabled']) != (action == 'enable') for r in rows.values()):
                raise HTTPException(409, '兑换码状态已改变，请刷新后重新选择')
            result = {'ok': True, 'count': len(ids)}
            if action in ('view', 'copy'):
                result['codes'] = [db.decrypt(rows[key]['cipher']) for key in ids]
            elif action == 'delete':
                con.execute(f'DELETE FROM member_point_codes WHERE id IN ({marks}) AND used_by IS NULL', ids)
            else:
                con.execute(f'UPDATE member_point_codes SET disabled=? WHERE id IN ({marks}) AND used_by IS NULL',
                            [int(action == 'disable'), *ids])
            target = ids[0] if len(ids) == 1 else f'{len(ids)} 个兑换码'
            db.audit(user['username'], 'member_point_codes_' + action, target, con)
        return result

    @app.post('/api/admin/members/point-codes/batches/{batch_id}/copy')
    def copy_point_code_batch(batch_id: str, user=Depends(admin_session)):
        with db.connect(write=True) as con:
            codes = [db.decrypt(r['cipher']) for r in con.execute("""SELECT cipher FROM member_point_codes
                WHERE batch_id=? AND used_by IS NULL AND disabled=0 ORDER BY rowid""", (batch_id,))]
            if not codes:
                raise HTTPException(409, '该批次没有可用的兑换码')
            db.audit(user['username'], 'member_point_codes_copy', f'{batch_id} · {len(codes)} 个', con)
        return {'ok': True, 'count': len(codes), 'codes': codes}

    @app.get('/api/admin/members')
    def overview(section: Literal['prizes','members','redemptions','invitations','ledger']='prizes', q: str=Query(default='',max_length=100),
                 page: int=Query(default=1,ge=1,le=100000), page_size: int=Query(default=20,ge=1,le=100), member_id: str=Query(default='',max_length=64), user=Depends(admin_session)):
        with db.connect() as con:
            queries={
                'members':('SELECT a.id,a.email,a.name,a.balance,a.enabled,a.created,a.last_login,EXISTS(SELECT 1 FROM member_linuxsb l WHERE l.member_id=a.id) linuxsb,b.member_id IS NOT NULL baipiao,b.registered baipiao_registered,COALESCE(p.bio,\'\') bio FROM member_accounts a LEFT JOIN member_profiles p ON p.member_id=a.id LEFT JOIN member_baipiao b ON b.member_id=a.id', "a.email||' '||a.name", 'a.id'),
                'redemptions':('SELECT r.id,r.member_id,r.prize_id,r.title,r.cost,r.status,r.created,a.email FROM member_redemptions r JOIN member_accounts a ON a.id=r.member_id', "a.email||' '||r.title||' '||r.id",'r.member_id'),
                'ledger':('SELECT l.*,a.email FROM member_ledger l JOIN member_accounts a ON a.id=l.member_id',"a.email||' '||l.reason",'l.member_id'),
                'invitations':('SELECT i.*,a.email inviter_email,b.email invitee_email FROM member_invites i JOIN member_accounts a ON a.id=i.inviter_id JOIN member_accounts b ON b.id=i.invitee_id',"a.email||' '||b.email",'i.inviter_id')}
            data={};counts={}
            for kind,(query,search,owner) in queries.items():
                query+=' WHERE '+search+' LIKE ?';args=['%'+q+'%']
                if member_id:
                    query+=' AND '+owner+'=?';args.append(member_id)
                counts[kind]=con.execute('SELECT COUNT(*) FROM ('+query+')',args).fetchone()[0]
                alias={'members':'a','redemptions':'r','ledger':'l','invitations':'i'}[kind]
                data[kind]=[dict(r) for r in con.execute(query+' ORDER BY '+alias+'.created DESC LIMIT ? OFFSET ?',args+[page_size,(page-1)*page_size if section==kind else 0])]
            totals = con.execute('SELECT COUNT(*),COALESCE(SUM(balance),0) FROM member_accounts').fetchone()
            catalog=prizes(con,True)
            if q:catalog=[p for p in catalog if q.lower() in (p['title']+' '+p['category']).lower()]
            counts['prizes']=len(catalog)
            return data | {'prizes':catalog[(page-1)*page_size:page*page_size] if section=='prizes' else catalog[:page_size],
                    'rules':rules(con),'counts':counts,'section':section,'page':page,'page_size':page_size,
                    'totals':{'members':totals[0],'balance':totals[1],'invitations':con.execute('SELECT COUNT(*) FROM member_invites').fetchone()[0]}}

    @app.get('/api/admin/members/accounts/{key}')
    def member_detail(key: str, user=Depends(admin_session)):
        with db.connect() as con:
            row=con.execute('SELECT * FROM member_accounts WHERE id=?',(key,)).fetchone()
            if not row:raise HTTPException(404,'用户不存在')
            profile=con.execute('SELECT bio FROM member_profiles WHERE member_id=?',(key,)).fetchone()
            inviter=con.execute('SELECT a.email FROM member_invites i JOIN member_accounts a ON a.id=i.inviter_id WHERE i.invitee_id=?',(key,)).fetchone()
            linked = con.execute('SELECT nickname FROM member_linuxsb WHERE member_id=?', (key,)).fetchone()
            bp = con.execute('SELECT nickname,registered FROM member_baipiao WHERE member_id=?', (key,)).fetchone()
            return dict(row)|{'baipiao':bool(bp), 'baipiao_name':bp['nickname'] if bp else '',
                              'baipiao_registered':bool(bp and bp['registered']), 'linuxsb':bool(linked), 'linuxsb_name':linked[0] if linked else '', 'bio':profile[0] if profile else '', 'inviter_email':inviter[0] if inviter else '',
                'invite_code':key,'ledger':[dict(r) for r in con.execute('SELECT * FROM member_ledger WHERE member_id=? ORDER BY created DESC LIMIT 20',(key,))]}

    @app.put('/api/admin/members/accounts/{key}')
    def member_edit(key: str, spec: AccountEdit, user=Depends(admin_session)):
        with db.connect(write=True) as con:
            if not con.execute('UPDATE member_accounts SET name=?,enabled=? WHERE id=?',(spec.name,spec.enabled,key)).rowcount:
                raise HTTPException(404,'用户不存在')
            con.execute('INSERT INTO member_profiles VALUES(?,?) ON CONFLICT(member_id) DO UPDATE SET bio=excluded.bio',(key,spec.bio))
            if not spec.enabled:con.execute('DELETE FROM member_sessions WHERE member_id=?',(key,))
            db.audit(user['username'],'member_updated:'+spec.reason,key,con)
        return {'ok':True}

    @app.post('/api/admin/members/prizes')
    def add_prize(spec: PrizeWrite, user=Depends(admin_session)):
        key = ident()
        with db.connect(write=True) as con:
            if spec.codes and spec.kind!='code':raise HTTPException(422,'仅兑换码奖品可导入兑换码')
            con.execute('INSERT INTO member_prizes VALUES(?,?,?)', (key,json.dumps(spec.model_dump(exclude={'codes','version'}),ensure_ascii=False),now()))
            import_codes(con,key,spec.codes)
            db.audit(user['username'],'member_prize_created',key,con)
        return {'id':key}

    @app.put('/api/admin/members/rules')
    def update_rules(spec: Rules, user=Depends(admin_session)):
        with db.connect(write=True) as con:
            db.save('member_settings', 'rules', spec.model_dump(), con)
            db.audit(user['username'], 'member_rules_updated', 'rules', con)
        return {'ok':True}

    @app.put('/api/admin/members/prizes/{key}')
    def update_prize(key: str, spec: PrizeWrite, user=Depends(admin_session)):
        with db.connect(write=True) as con:
            row = con.execute('SELECT data,updated FROM member_prizes WHERE id=?', (key,)).fetchone()
            if not row or json.loads(row[0]).get('deleted'):
                raise HTTPException(404,'奖品不存在')
            if json.loads(row[0])['kind'] != spec.kind:
                raise HTTPException(409,'已建奖品不能切换发放方式，请新建奖品')
            if spec.version is not None and row['updated']!=spec.version:
                raise HTTPException(409,'奖品或库存已更新，请刷新后重新编辑')
            if spec.codes and spec.kind!='code':raise HTTPException(422,'仅兑换码奖品可导入兑换码')
            import_codes(con,key,spec.codes)
            con.execute('UPDATE member_prizes SET data=?,updated=? WHERE id=?',(json.dumps(spec.model_dump(exclude={'codes','version'}),ensure_ascii=False),now(),key))
            db.audit(user['username'],'member_prize_updated',key,con)
        return {'ok':True}

    @app.post('/api/admin/members/prizes/{key}/codes')
    def add_codes(key: str, spec: Codes, user=Depends(admin_session)):
        with db.connect(write=True) as con:
            row = con.execute('SELECT data FROM member_prizes WHERE id=?',(key,)).fetchone()
            if not row or json.loads(row[0]).get('deleted') or json.loads(row[0])['kind'] != 'code':
                raise HTTPException(404,'兑换码奖品不存在')
            import_codes(con,key,spec.codes)
            con.execute('UPDATE member_prizes SET updated=? WHERE id=?',(now(),key))
            db.audit(user['username'],'member_codes_added',key,con)
        return {'added':len(spec.codes)}

    @app.delete('/api/admin/members/prizes/{key}')
    def delete_prize(key: str, user=Depends(admin_session)):
        with db.connect(write=True) as con:
            row=con.execute('SELECT data FROM member_prizes WHERE id=?',(key,)).fetchone()
            if not row or json.loads(row[0]).get('deleted'):raise HTTPException(404,'奖品不存在')
            prize=json.loads(row[0]);prize.update(deleted=True,enabled=False)
            con.execute('UPDATE member_prizes SET data=?,updated=? WHERE id=?',(json.dumps(prize,ensure_ascii=False),now(),key))
            db.audit(user['username'],'member_prize_deleted',key,con)
        return {'ok':True}

    @app.post('/api/admin/members/redemptions/{key}/fulfill')
    def fulfill(key: str, spec: Fulfill, user=Depends(admin_session)):
        with db.connect(write=True) as con:
            row = con.execute('SELECT status FROM member_redemptions WHERE id=?',(key,)).fetchone()
            if not row or row[0] != 'pending':
                raise HTTPException(409,'兑换记录不存在或已处理')
            con.execute("UPDATE member_redemptions SET status='delivered',delivery_cipher=? WHERE id=?",(db.encrypt(spec.delivery),key))
            db.audit(user['username'],'member_redemption_fulfilled',key,con)
        return {'ok':True}

    @app.post('/api/admin/members/redemptions/{key}/cancel')
    def cancel_order(key: str, user=Depends(admin_session)):
        with db.connect(write=True) as con:
            row = con.execute('SELECT * FROM member_redemptions WHERE id=?',(key,)).fetchone()
            if not row or row['status'] != 'pending':
                raise HTTPException(409,'只能取消尚未发放的兑换')
            credit(con,row['member_id'],row['cost'],'兑换退回 · '+row['title'],'refund:'+key)
            prize_row = con.execute('SELECT data FROM member_prizes WHERE id=?',(row['prize_id'],)).fetchone()
            if prize_row:
                prize = json.loads(prize_row[0]);prize['stock'] += 1
                con.execute('UPDATE member_prizes SET data=?,updated=? WHERE id=?',(json.dumps(prize,ensure_ascii=False),now(),row['prize_id']))
            con.execute("UPDATE member_redemptions SET status='cancelled' WHERE id=?",(key,))
            db.audit(user['username'],'member_redemption_cancelled',key,con)
        return {'ok':True}

    return session, require_active
