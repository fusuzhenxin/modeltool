"""Shared authorization-code flow for ModelTool member logins and explicit account linking."""
import base64
import hashlib
import json
import os
import re
import secrets
import sqlite3
import threading
import time
from typing import Callable, Literal, NamedTuple
from urllib.parse import urlencode, urlsplit

import httpx
from cryptography.fernet import InvalidToken
import jwt
from fastapi import HTTPException, Request, Response
from fastapi.responses import RedirectResponse
from pydantic import Field

from .core import digest, now
from .models import StrictModel

TTL = 600


class Start(StrictModel):
    action: Literal['login', 'bind']
    invite_code: str = Field(default='', pattern=r'^(?:[a-f0-9]{24})?$')
    next: str = Field(default='points.html', max_length=1024)


class LoginRoutes(NamedTuple):
    enabled: Callable
    callback: Callable
    callback_path: str
    cookie_prefix: str


def config(db, key, callback, local_alias=None):
    prefix = key.upper() + '_'
    path = db.directory / (key + '.json')
    try:
        values = json.loads(path.read_text(encoding='utf-8-sig')) if path.exists() else {}
        client, secret, redirect = (os.getenv(prefix + field, values.get(field, ''))
                                    for field in ('CLIENT_ID', 'CLIENT_SECRET', 'REDIRECT_URI'))
        if not secret and values.get('CLIENT_SECRET_CIPHER'):
            secret = db.decrypt(values['CLIENT_SECRET_CIPHER'])
        if not all(isinstance(v, str) and v.strip() for v in (client, secret, redirect)):
            return None
        uri = urlsplit(redirect)
        # A development app can already be registered against another loopback path.
        # Never permit a shared callback on a public host.
        local = uri.scheme == 'http' and uri.hostname in ('localhost', '127.0.0.1', '::1')
        if (not uri.hostname or uri.username is not None or
                (uri.path != callback and not (local and uri.path == local_alias)) or
                uri.query or uri.fragment or uri.scheme not in ('https', 'http') or
                (uri.scheme == 'http' and not local)):
            return None
        return client, secret, redirect
    except (ValueError, AttributeError, OSError, TypeError, InvalidToken):
        return None


def fetch(client, endpoint, **kwargs):
    response = client.request('POST' if 'data' in kwargs else 'GET', endpoint, **kwargs)
    response.raise_for_status()
    data = response.json()
    if response.status_code != 200 or not isinstance(data, dict):
        raise ValueError()
    return data


class Provider:
    key: str
    label: str
    result_key: str
    issuer: str
    authorize: str
    token: str
    jwks: str
    userinfo: str
    require_iss = False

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
                             for key in fetch(http, self.jwks)['keys']
                             if key.get('kty') == 'RSA' and key.get('use', 'sig') == 'sig'
                             and key.get('alg', 'RS256') == 'RS256'}
                self.loaded = current
            return self.keys[kid]

    def identify(self, code, verifier, nonce):
        client, secret, redirect = self.settings
        with httpx.Client(timeout=8, follow_redirects=False) as http:
            token = fetch(http, self.token, data={
                'client_id': client, 'client_secret': secret, 'redirect_uri': redirect,
                'code': code, 'code_verifier': verifier, 'grant_type': 'authorization_code'})
            access = token['access_token']
            if token['token_type'].lower() != 'bearer' or not isinstance(access, str) or not access:
                raise ValueError()
            signed = token['id_token']
            claims = jwt.decode(signed, self.signing_key(http, signed), algorithms=['RS256'],
                                issuer=self.issuer, audience=client, options={'strict_aud': True,
                                'require': ['iss', 'aud', 'sub', 'iat', 'exp', 'nonce']})
            if (claims['nonce'] != nonce or not claims['sub'].strip() or
                    claims.get('azp', client) != client):
                raise ValueError()
            info = fetch(http, self.userinfo, headers={'Authorization': 'Bearer ' + access})
            if info['sub'] != claims['sub'] or len(claims['sub']) > 255:
                raise ValueError()
            return info


def profile(info):
    name = ' '.join((info.get('name') or info.get('preferred_username') or info.get('username') or '').split())[:30]
    picture = info.get('picture') or info.get('avatar_url') or ''
    if not re.fullmatch(r'https://[^\s\\]{1,2000}', picture) or not urlsplit(picture).hostname or urlsplit(picture).username:
        picture = ''
    return name, picture


def register(app, db, session, require_active, create_member, issue_session, source_address, cookie, *,
             provider_type, resolve, prefix, local_alias=None):
    with db.connect(write=True) as con:
        con.executescript('''
            CREATE TABLE IF NOT EXISTS member_oauth_flows (
                state_hash TEXT PRIMARY KEY, browser_hash TEXT NOT NULL,
                address TEXT NOT NULL, expires INTEGER NOT NULL, payload TEXT NOT NULL);
            CREATE INDEX IF NOT EXISTS member_flow_expiry ON member_oauth_flows(expires);
        ''')
    callback_path = prefix + '/callback'
    settings = config(db, provider_type.key, callback_path, local_alias)
    if settings:
        callback_path = urlsplit(settings[2]).path
    provider = provider_type(settings)
    result_key = provider.result_key
    cookie_prefix = 'mt_' + result_key + '_'

    def enabled(request):
        return bool(settings and str(request.base_url).rstrip('/') + callback_path == settings[2])

    @app.post(prefix + '/start', name=provider.key + '_start')
    def start(spec: Start, request: Request, response: Response):
        if not enabled(request):
            raise HTTPException(503, f'当前地址暂未开放 {provider.label} 登录')
        client, _, redirect = settings
        member = session(request) if spec.action == 'bind' else None
        state, browser, nonce, verifier = (secrets.token_urlsafe(32) for _ in range(4))
        next_page = spec.next if re.fullmatch(r'[a-zA-Z0-9_-]+\.html([?#][^\s\\]*)?', spec.next) else 'points.html'
        flow = {'provider':provider.key, 'client':client, 'redirect':redirect, 'verifier':verifier, 'nonce':nonce,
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
        response.set_cookie(cookie_prefix + state, browser, max_age=TTL, path=callback_path, httponly=True,
                            secure=request.url.scheme == 'https', samesite='lax')
        challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip('=')
        return {'url': provider.authorize + '?' + urlencode({
            'response_type':'code', 'client_id':client, 'redirect_uri':redirect, 'scope':'openid profile email',
            'state':state, 'nonce':nonce, 'code_challenge':challenge, 'code_challenge_method':'S256'})}


    def callback(request: Request):
        params = request.query_params
        state = params.get('state', '')
        if (not enabled(request) or request.url.path != callback_path or len(params.getlist('state')) != 1
                or not re.fullmatch(r'[\w-]{43}', state, re.ASCII)):
            return RedirectResponse(f'/login.html?{result_key}=expired', 303)
        cookie_name = cookie_prefix + state
        browser = request.cookies.get(cookie_name)
        if not browser:
            return RedirectResponse(f'/login.html?{result_key}=expired', 303)
        with db.connect(write=True) as con:
            row = con.execute('DELETE FROM member_oauth_flows WHERE state_hash=? AND browser_hash=? AND expires>? RETURNING payload',
                              (digest(state), digest(browser), now())).fetchone()
        if not row:
            return RedirectResponse(f'/login.html?{result_key}=expired', 303)
        flow = json.loads(db.decrypt(row[0]))
        def failure(reason):
            if flow['member_id']:
                url = f'/points.html?{result_key}=' + reason
            else:
                url = '/login.html?' + urlencode({result_key:reason, 'next':flow['next'], 'invite':flow['invite']})
            response = RedirectResponse(url, 303)
            response.delete_cookie(cookie_name, path=callback_path)
            return response

        if (flow.get('provider', 'linuxsb') != provider.key or flow['client'] != settings[0]
                or flow['redirect'] != settings[2]):
            return failure('expired')
        if 'error' in params:
            return failure('cancelled' if params.get('error') == 'access_denied' else 'failed')
        if (provider.require_iss or 'iss' in params) and params.getlist('iss') != [provider.issuer]:
            return failure('failed')
        if len(params.getlist('code')) != 1 or not 0 < len(params['code']) <= 2048:
            return failure('failed')
        try:
            info = provider.identify(params['code'], flow['verifier'], flow['nonce'])
        except (httpx.HTTPError, jwt.PyJWTError, LookupError, ValueError, AttributeError, TypeError, OverflowError):
            return failure('failed')
        response = RedirectResponse(f'/points.html?{result_key}=bound' if flow['member_id'] else '/' + flow['next'], 303)
        response.delete_cookie(cookie_name, path=callback_path)
        try:
            with db.connect(write=True) as con:
                member_id = resolve(con, settings[0], info, flow, create_member, require_active)
                issue_session(con, member_id, flow['token'], request, response)
        except HTTPException as exc:
            return failure({401:'expired', 403:'disabled', 409:'conflict', 422:'email', 423:'inactive'}.get(exc.status_code, 'failed'))
        except (sqlite3.IntegrityError, TypeError, ValueError, AttributeError):
            return failure('failed')
        return response

    return LoginRoutes(enabled, callback, callback_path, cookie_prefix)
