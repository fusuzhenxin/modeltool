import base64
import hashlib
import os
import re
import secrets
import tempfile
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

import httpx
import jwt
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi.testclient import TestClient

from backend import baipiao, linuxsb
from backend.app import create_app

BASE = 'http://127.0.0.1:8767'


class BaipiaoTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.key = rsa.generate_private_key(public_exponent=65537, key_size=2048)

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.mail = []
        self.secret = secrets.token_urlsafe(32)
        with patch.dict(os.environ, BAIPIAO_CLIENT_ID='test-bp', BAIPIAO_CLIENT_SECRET=self.secret,
                        BAIPIAO_REDIRECT_URI=BASE + baipiao.CALLBACK, LINUXSB_CLIENT_ID='test-sb',
                        LINUXSB_CLIENT_SECRET='sb-secret', LINUXSB_REDIRECT_URI=BASE + linuxsb.CALLBACK):
            self.app = create_app(tmp.name, member_mail_sender=self.mail.append)
        self.db = self.app.state.db
        self.client = self.browser()
        self.info = dict(sub='42', active=True, email_verified=True, email='Main.Test+bp@googlemail.com',
                         name='社区昵称', picture='https://baipiao.org/avatar.png')
        self.flows, self.exchanges = {}, []
        client_class = httpx.Client
        def fake_client(**kwargs):
            return client_class(transport=httpx.MockTransport(self.provider), **kwargs)
        mock = patch('backend.member_oidc.httpx.Client', side_effect=fake_client)
        mock.start()
        self.addCleanup(mock.stop)

    def browser(self):
        browser = TestClient(self.app, base_url=BASE, follow_redirects=False)
        self.addCleanup(browser.close)
        return browser

    def provider(self, request):
        url = str(request.url)
        if url == baipiao.Provider.jwks:
            jwk = jwt.algorithms.RSAAlgorithm.to_jwk(self.key.public_key(), as_dict=True)
            return httpx.Response(200, json={'keys':[dict(jwk, kid='test', alg='RS256', use='sig')]})
        if url == baipiao.Provider.userinfo:
            self.assertEqual(request.headers['authorization'], 'Bearer test-access')
            return httpx.Response(200, json=self.info)
        self.assertEqual(url, 'https://baipiao.org/bbs/api/connect/token')
        self.assertEqual(request.method, 'POST')
        values = parse_qs(request.content.decode())
        self.assertEqual(values['client_id'], ['test-bp'])
        self.assertEqual(values['client_secret'], [self.secret])
        self.assertEqual(values['redirect_uri'], [getattr(self, 'redirect', BASE + baipiao.CALLBACK)])
        challenge = base64.urlsafe_b64encode(hashlib.sha256(values['code_verifier'][0].encode()).digest())
        flow = self.flows[values['code'][0]]
        self.exchanges.append(flow)
        self.assertEqual(challenge.decode().rstrip('='), flow['code_challenge'][0])
        now = int(time.time())
        claims = dict(iss=baipiao.ISSUER, aud='test-bp', sub='42', iat=now, exp=now+600, nonce=flow['nonce'][0])
        signed = jwt.encode(claims, self.key, algorithm='RS256', headers={'kid':'test'})
        return httpx.Response(200, json=dict(token_type='Bearer', access_token='test-access', id_token=signed))

    def start(self, client=None, csrf='', **extra):
        r = (client or self.client).post(baipiao.PREFIX+'/start',
              json={'action':'bind' if csrf else 'login', **extra}, headers={'X-Member-CSRF':csrf})
        self.assertEqual(r.status_code, 200)
        self.assertNotIn(self.secret, r.text)
        url = urlsplit(r.json()['url'])
        self.assertEqual((url.scheme, url.netloc, url.path), ('https','baipiao.org','/bbs/connect/authorize'))
        flow = parse_qs(url.query)
        self.assertEqual(flow['code_challenge_method'], ['S256'])
        self.assertEqual(flow['scope'], ['openid profile email'])
        code = secrets.token_hex(12)
        self.flows[code] = flow
        return {'code':code, 'state':flow['state'][0], 'iss':baipiao.ISSUER}

    def finish(self, params, client=None):
        r = (client or self.client).get(baipiao.CALLBACK, params=params)
        self.assertEqual(r.status_code, 303)
        self.assertEqual(r.headers['referrer-policy'], 'no-referrer')
        self.assertEqual(r.headers['cache-control'], 'no-store')
        self.assertNotIn(params['code'], r.headers['location'])
        return r.headers['location']

    def email_login(self, client):
        challenge = client.post('/api/member/code', json={'email':'maintest@gmail.com'}).json()['challenge']
        code = re.search(r'\d{6}', self.mail[-1]['body'])[0]
        return client.post('/api/member/verify', json={'challenge':challenge,'code':code}).json()


    def test_concurrent_signup_rewards_once_and_email_login_uses_same_account(self):
        browsers = [self.client, self.browser()]
        flows = [self.start(c, next='lottery.html') for c in browsers]
        with ThreadPoolExecutor(2) as pool:
            self.assertEqual(list(pool.map(self.finish, flows, browsers)), ['/lottery.html']*2)
        center = self.client.get('/api/member/center').json()
        self.assertEqual(center['member']['balance'], 30)
        self.assertEqual(center['baipiao']['nickname'], '社区昵称')
        self.assertEqual(len(center['ledger']), 1)
        self.assertEqual(self.email_login(self.browser())['member'], center['member'])
        self.assertIn('expired', self.finish(flows[0]))
        self.info['email'] = 'changed@example.com'
        other = self.browser()
        self.assertEqual(self.finish(self.start(other), other), '/points.html')
        self.assertEqual(other.get('/api/member/session').json()['member'], center['member'])
        admin = self.browser()
        setup = admin.post('/api/auth/setup', json={'username':'admin','password':secrets.token_hex(16),
                          'token':(self.db.directory/'setup.token').read_text()})
        self.assertEqual(setup.status_code, 200)
        rows = admin.get('/api/admin/members?section=members').json()['members']
        self.assertEqual(len(rows), 1)
        self.assertTrue(rows[0]['baipiao_registered'])
        self.assertTrue(admin.get('/api/admin/members/accounts/'+rows[0]['id']).json()['baipiao'])

    def test_explicit_bind_only_and_both_providers_can_login(self):
        original = self.email_login(self.client)
        other = self.browser()
        self.assertIn('conflict', self.finish(self.start(other), other))
        self.assertFalse(other.get('/api/member/session').json()['authenticated'])
        self.assertEqual(self.client.post(baipiao.PREFIX+'/start', json={'action':'bind'}).status_code, 403)
        self.assertEqual(self.finish(self.start(csrf=original['csrf'])), '/points.html?baipiao=bound')
        csrf = self.client.get('/api/member/session').json()['csrf']
        def sb_action(c, mode):
            url = c.post(linuxsb.PREFIX+'/start', json={'action':mode}, headers={'X-Member-CSRF':csrf}).json()['url']
            state = parse_qs(urlsplit(url).query)['state'][0]
            with patch.object(linuxsb.Provider, 'identify', return_value={'sub':'42','name':'同一编号'}):
                return c.get(linuxsb.CALLBACK, params={'code':'sb-code','state':state}).headers['location']
        self.assertEqual(sb_action(self.client, 'bind'), '/points.html?sb=bound')
        center = self.client.get('/api/member/center').json()
        self.assertTrue(center['linuxsb'] and center['baipiao'])
        self.assertEqual(center['member'], original['member'])
        self.assertEqual(self.finish(self.start(other), other), '/points.html')
        sb = self.browser()
        self.assertEqual(sb_action(sb, 'login'), '/points.html')
        for browser in [sb, other]:
            self.assertEqual(browser.get('/api/member/session').json()['member'], original['member'])

    def test_bad_or_cross_provider_response(self):
        for issuer in [None, linuxsb.ISSUER]:
            params = self.start()
            if issuer:
                params['iss'] = issuer
            else:
                del params['iss']
            self.assertIn('failed', self.finish(params))
        params = self.start()
        self.assertIn('expired', self.client.get(linuxsb.CALLBACK, params=params).headers['location'])
        self.assertIn('expired', self.finish(params, self.browser()))
        self.assertIn('cancelled', self.finish(dict(params, error='access_denied')))
        self.assertEqual(self.exchanges, [])
        self.info['sub'] = 'different'
        self.assertIn('failed', self.finish(self.start()))
        self.assertFalse(self.client.get('/api/member/session').json()['authenticated'])

    def test_unverified_inactive_and_disabled_accounts(self):
        self.info['active'] = False
        self.assertIn('inactive', self.finish(self.start()))
        self.info.update(active=True, email_verified=False)
        self.assertIn('email', self.finish(self.start()))
        self.info['email_verified'] = True
        self.assertEqual(self.finish(self.start(next='//other.example')), '/points.html')
        with self.db.connect(write=True) as con:
            con.execute('UPDATE member_accounts SET enabled=0')
        other = self.browser()
        self.assertIn('disabled', self.finish(self.start(other), other))
        self.assertFalse(other.get('/api/member/session').json()['authenticated'])

    def test_cancelled_session_does_not_bind_and_bad_config_is_isolated(self):
        auth = self.email_login(self.client)
        pending = self.start(csrf=auth['csrf'])
        self.client.post('/api/member/logout', json={}, headers={'X-Member-CSRF':auth['csrf']})
        self.assertIn('expired', self.finish(pending))
        with self.db.connect() as con:
            self.assertEqual(con.execute('SELECT count(*) FROM member_baipiao').fetchone()[0], 0)
        with patch.dict(os.environ, BAIPIAO_REDIRECT_URI='http://wrong.example'+baipiao.CALLBACK,
                        LINUXSB_CLIENT_ID='app', LINUXSB_CLIENT_SECRET='test', LINUXSB_REDIRECT_URI=BASE+linuxsb.CALLBACK):
            other = TestClient(create_app(self.db.directory), base_url=BASE)
            self.addCleanup(other.close)
            catalog = other.get('/api/member/catalog').json()
            self.assertTrue(catalog['linuxsb'])
            self.assertFalse(catalog['baipiao'])
            self.assertEqual(other.post(baipiao.PREFIX+'/start', json={'action':'login'}).status_code, 503)

    def test_loopback_only_shared_callback_routes_by_browser_transaction(self):
        self.redirect = BASE + linuxsb.CALLBACK
        with patch.dict(os.environ, BAIPIAO_CLIENT_ID='test-bp', BAIPIAO_CLIENT_SECRET=self.secret,
                        BAIPIAO_REDIRECT_URI=self.redirect, LINUXSB_CLIENT_ID='test-sb',
                        LINUXSB_CLIENT_SECRET='sb-secret', LINUXSB_REDIRECT_URI=self.redirect):
            self.app = create_app(self.db.directory)
        client = self.browser()
        sb_url = client.post(linuxsb.PREFIX+'/start',json={'action':'login'}).json()['url']
        sb_state = parse_qs(urlsplit(sb_url).query)['state'][0]
        bp = self.start(client)
        self.assertIn('expired', self.finish(bp, client))
        self.assertEqual(self.exchanges, [])
        with patch.object(linuxsb.Provider, 'identify', side_effect=AssertionError('wrong provider')):
            wrong = dict(self.start(client), iss=linuxsb.ISSUER)
            self.assertIn('failed', client.get(linuxsb.CALLBACK, params=wrong).headers['location'])
            self.assertEqual(self.exchanges, [])
            self.assertEqual(client.get(linuxsb.CALLBACK, params=bp).headers['location'], '/points.html')
        self.assertEqual(len(self.exchanges), 1)
        self.assertTrue(client.get('/api/member/center').json()['baipiao'])
        cancel = client.get(linuxsb.CALLBACK, params={'state':sb_state, 'error':'access_denied'})
        self.assertIn('sb=cancelled', cancel.headers['location'])
        with patch.dict(os.environ, BAIPIAO_CLIENT_ID='test-bp', BAIPIAO_CLIENT_SECRET=self.secret,
                        BAIPIAO_REDIRECT_URI='https://www.modeltool.cn'+linuxsb.CALLBACK,
                        MODELTOOL_ALLOWED_HOSTS='www.modeltool.cn'):
            public = TestClient(create_app(self.db.directory), base_url='https://www.modeltool.cn')
            self.addCleanup(public.close)
            self.assertFalse(public.get('/api/member/catalog').json()['baipiao'])
