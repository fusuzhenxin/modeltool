"""Linux.SB OIDC for public members. Credentials and tokens stay on the server."""
import base64
import hashlib
import json
import os
import re
import secrets
import sqlite3
import threading
import time
from typing import Literal
from urllib.parse import urlencode, urlsplit

import httpx
import jwt
from fastapi import HTTPException, Request, Response
from fastapi.responses import RedirectResponse
from pydantic import Field

from .core import digest, now
from .models import StrictModel

ISSUER = 'https://linux.sb'
API = 'https://sb.luyou.net/forum_oauth_'
PREFIX = '/api/member/oauth/linuxsb'
CALLBACK = PREFIX + '/callback'
TTL = 600


class Start(StrictModel):
    action: Literal['login', 'bind']
    invite_code: str = Field(default='', pattern=r'^(?:[a-f0-9]{24})?$')
    next: str = Field(default='points.html', max_length=1024)


def config(directory):
    path = directory / 'linuxsb.json'
    try:
        values = json.loads(path.read_text(encoding='utf-8-sig')) if path.exists() else {}
        client, secret, redirect = (os.getenv('LINUXSB_' + key, values.get(key, ''))
                                    for key in ('CLIENT_ID', 'CLIENT_SECRET', 'REDIRECT_URI'))
        if not all(isinstance(v, str) and v.strip() for v in (client, secret, redirect)):
            return None
        uri = urlsplit(redirect)
        if (not uri.hostname or uri.username is not None or uri.path != CALLBACK or
                uri.query or uri.fragment or uri.scheme not in ('https', 'http') or
                (uri.scheme == 'http' and uri.hostname not in ('localhost', '127.0.0.1', '::1'))):
            return None
        return client, secret, redirect
    except (ValueError, AttributeError, OSError):
        return None


def fetch(client, endpoint, **kwargs):
    response = client.request('POST' if 'data' in kwargs else 'GET', API + endpoint, **kwargs)
    response.raise_for_status()
    data = response.json()
    if response.status_code != 200 or not isinstance(data, dict):
        raise ValueError()
    return data


class Provider:
    def __init__(self, settings):
        self.settings = settings
        self.keys = {}
        self.lock = threading.Lock()
        self.loaded = self.attempted = float('-inf')

    def signing_key(self, http, token):
        header = jwt.get_unverified_header(token)
        kid = header.get('kid')
        if header.get('alg') != 'RS256' or not isinstance(kid, str) or not kid:
            raise ValueError()
        with self.lock:
            current = time.monotonic()
            if current - self.loaded >= 3600 or kid not in self.keys:
                if current - self.attempted < 10:
                    raise ValueError()
                self.attempted = current
                self.keys = {key['kid']: jwt.PyJWK.from_dict(key, algorithm='RS256').key
                             for key in fetch(http, 'jwks')['keys']
                             if key.get('kty') == 'RSA' and key.get('use', 'sig') == 'sig'
                             and key.get('alg', 'RS256') == 'RS256'}
                self.loaded = current
            return self.keys[kid]

    def identify(self, code, verifier, nonce):
        client, secret, redirect = self.settings
        with httpx.Client(timeout=8, follow_redirects=False) as http:
            token = fetch(http, 'token', data={
                'client_id': client, 'client_secret': secret, 'redirect_uri': redirect,
                'code': code, 'code_verifier': verifier, 'grant_type': 'authorization_code'})
            access = token['access_token']
            if token['token_type'].lower() != 'bearer' or not isinstance(access, str) or not access:
                raise ValueError()
            signed = token['id_token']
            claims = jwt.decode(signed, self.signing_key(http, signed), algorithms=['RS256'],
                                issuer=ISSUER, audience=client, options={'strict_aud': True,
                                'require': ['iss', 'aud', 'sub', 'iat', 'exp', 'nonce']})
            if (claims['nonce'] != nonce or not claims['sub'].strip() or
                    claims.get('azp', client) != client):
                raise ValueError()
            info = fetch(http, 'userinfo', headers={'Authorization': 'Bearer ' + access})
            if info['sub'] != claims['sub']:
                raise ValueError()
            return info


def install(db):
    with db.connect(write=True) as con:
        con.executescript('''
            CREATE TABLE IF NOT EXISTS member_linuxsb (
                issuer TEXT NOT NULL, client_id TEXT NOT NULL, subject TEXT NOT NULL,
                member_id TEXT NOT NULL UNIQUE REFERENCES member_accounts(id),
                nickname TEXT NOT NULL, picture TEXT NOT NULL, created INTEGER NOT NULL,
                PRIMARY KEY(issuer,client_id,subject));
            CREATE TABLE IF NOT EXISTS member_oauth_flows (
                state_hash TEXT PRIMARY KEY, browser_hash TEXT NOT NULL,
                address TEXT NOT NULL, expires INTEGER NOT NULL, payload TEXT NOT NULL);
            CREATE INDEX IF NOT EXISTS member_flow_expiry ON member_oauth_flows(expires);
        ''')


def resolve(con, client_id, info, flow, create_member, require_active):
    identity = (ISSUER, client_id, info['sub'])
    link = con.execute('SELECT member_id FROM member_linuxsb WHERE issuer=? AND client_id=? AND subject=?',
                       identity).fetchone()
    name = ' '.join((info.get('name') or info.get('preferred_username') or '').split())[:30]
    picture = info.get('picture') or ''
    if not re.fullmatch(r'https://[^\s\\]{1,2000}', picture) or not urlsplit(picture).hostname or urlsplit(picture).username:
        picture = ''
    if flow['member_id']:
        require_active(con, flow)
        member_id = flow['member_id']
        if link or con.execute('SELECT 1 FROM member_linuxsb WHERE member_id=?', (member_id,)).fetchone():
            raise HTTPException(409)
    elif link:
        member_id = link[0]
        if not con.execute('SELECT 1 FROM member_accounts WHERE id=? AND enabled=1', (member_id,)).fetchone():
            raise HTTPException(403)
        con.execute('UPDATE member_linuxsb SET nickname=?, picture=? WHERE member_id=?', (name, picture, member_id))
        return member_id
    else:
        email = (info.get('email') or '').lower()
        if not re.fullmatch(r'[a-z0-9._+-]{1,128}@oauth\.linux\.sb', email):
            email = digest(json.dumps(identity))[:32] + '@linuxsb.invalid'
        if con.execute('SELECT 1 FROM member_accounts WHERE email=?', (email,)).fetchone():
            raise HTTPException(409)
        member_id = create_member(con, email, flow['invite'], name if len(name) >= 2 else '')
    con.execute('INSERT INTO member_linuxsb VALUES(?,?,?,?,?,?,?)', (*identity, member_id, name, picture, now()))
    return member_id


def register(app, db, session, require_active, create_member, issue_session, source_address, cookie):
    install(db)
    settings = config(db.directory)
    provider = Provider(settings)

    def enabled(request):
        return bool(settings and str(request.base_url).rstrip('/') + CALLBACK == settings[2])

    @app.post(PREFIX + '/start')
    def start(spec: Start, request: Request, response: Response):
        if not enabled(request):
            raise HTTPException(503, '当前地址暂未开放 Linux.SB 登录')
        client, _, redirect = settings
        member = session(request) if spec.action == 'bind' else None
        state, browser, nonce, verifier = (secrets.token_urlsafe(32) for _ in range(4))
        next_page = spec.next if re.fullmatch(r'[a-zA-Z0-9_-]+\.html([?#][^\s\\]*)?', spec.next) else 'points.html'
        flow = {'client':client, 'redirect':redirect, 'verifier':verifier, 'nonce':nonce,
                'member_id':member['member_id'] if member else '', 'invite':spec.invite_code,
                'token':digest(request.cookies.get(cookie, '')), 'next':next_page}
        address = source_address(request)
        with db.connect(write=True) as con:
            con.execute('DELETE FROM member_oauth_flows WHERE expires<=?', (now(),))
            if con.execute('SELECT COUNT(*) FROM member_oauth_flows WHERE address=?', (address,)).fetchone()[0] >= 30:
                raise HTTPException(429, '发起授权次数较多，请稍后重试')
            if not member and con.execute('SELECT 1 FROM member_sessions WHERE token=? AND expires>?', (flow['token'], now())).fetchone():
                raise HTTPException(409, '请先退出当前账号，或在个人资料中绑定')
            if spec.invite_code and not con.execute('SELECT 1 FROM member_accounts WHERE id=? AND enabled=1', (spec.invite_code,)).fetchone():
                raise HTTPException(400, '邀请链接已失效，请使用正常登录入口')
            con.execute('INSERT INTO member_oauth_flows VALUES(?,?,?,?,?)',
                        (digest(state), digest(browser), address, now()+TTL, db.encrypt(json.dumps(flow))))
        response.set_cookie('mt_sb_' + state, browser, max_age=TTL, path=CALLBACK, httponly=True,
                            secure=request.url.scheme == 'https', samesite='lax')
        challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip('=')
        return {'url': ISSUER + '/forum_oauth_authorize?' + urlencode({
            'response_type':'code', 'client_id':client, 'redirect_uri':redirect, 'scope':'openid profile email',
            'state':state, 'nonce':nonce, 'code_challenge':challenge, 'code_challenge_method':'S256'})}

    @app.get(CALLBACK)
    def callback(request: Request):
        params = request.query_params
        state = params.get('state', '')
        if not enabled(request) or len(params.getlist('state')) != 1 or not re.fullmatch(r'[\w-]{43}', state, re.ASCII):
            return RedirectResponse('/login.html?sb=expired', 303)
        cookie_name = 'mt_sb_' + state
        browser = request.cookies.get(cookie_name)
        if not browser:
            return RedirectResponse('/login.html?sb=expired', 303)
        with db.connect(write=True) as con:
            row = con.execute('DELETE FROM member_oauth_flows WHERE state_hash=? AND browser_hash=? AND expires>? RETURNING payload',
                              (digest(state), digest(browser), now())).fetchone()
        if not row:
            return RedirectResponse('/login.html?sb=expired', 303)
        flow = json.loads(db.decrypt(row[0]))
        def failure(reason):
            if flow['member_id']:
                url = '/points.html?sb=' + reason
            else:
                url = '/login.html?' + urlencode({'sb':reason, 'next':flow['next'], 'invite':flow['invite']})
            response = RedirectResponse(url, 303)
            response.delete_cookie(cookie_name, path=CALLBACK)
            return response

        if flow['client'] != settings[0] or flow['redirect'] != settings[2]:
            return failure('expired')
        if 'error' in params:
            return failure('cancelled' if params.get('error') == 'access_denied' else 'failed')
        if len(params.getlist('code')) != 1 or not 0 < len(params['code']) <= 2048:
            return failure('failed')
        try:
            info = provider.identify(params['code'], flow['verifier'], flow['nonce'])
        except (httpx.HTTPError, jwt.PyJWTError, KeyError, ValueError, AttributeError, TypeError, OverflowError):
            return failure('failed')
        response = RedirectResponse('/points.html?sb=bound' if flow['member_id'] else '/' + flow['next'], 303)
        response.delete_cookie(cookie_name, path=CALLBACK)
        try:
            with db.connect(write=True) as con:
                member_id = resolve(con, settings[0], info, flow, create_member, require_active)
                issue_session(con, member_id, flow['token'], request, response)
        except HTTPException as exc:
            return failure({401:'expired', 403:'disabled', 409:'conflict'}.get(exc.status_code, 'failed'))
        except (sqlite3.IntegrityError, TypeError, ValueError, AttributeError):
            return failure('failed')
        return response

    return enabled
