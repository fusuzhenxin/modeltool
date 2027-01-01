import base64
import hashlib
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

from backend.app import create_app
from backend.linuxsb import CALLBACK, PREFIX
from backend.members import COOKIE

BASE = 'http://127.0.0.1:8767'


class LinuxSBTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        cls.other = rsa.generate_private_key(public_exponent=65537, key_size=2048)

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.mail, self.flows = [], {}
        self.secret = secrets.token_urlsafe(32)
        with patch.dict('os.environ', LINUXSB_CLIENT_ID='app', LINUXSB_CLIENT_SECRET=self.secret,
                        LINUXSB_REDIRECT_URI=BASE+CALLBACK):
            self.app = create_app(self.tmp.name, member_mail_sender=self.mail.append)
        self.db = self.app.state.db
        self.client = self.browser()
        self.subject = 'subject-1'
        self.profile = {'email':'user@oauth.linux.sb', 'name':'论坛用户', 'picture':'https://sb.luyou.net/avatar.svg'}
        self.bad = ''
        self.exchanges = 0
        self.client_class = httpx.Client
        mocked = patch('backend.member_oidc.httpx.Client', side_effect=self.transport)
        mocked.start()
        self.addCleanup(mocked.stop)

    def browser(self):
        client = TestClient(self.app, base_url=BASE, follow_redirects=False)
        self.addCleanup(client.close)
        return client

    def transport(self, **kwargs):
        return self.client_class(transport=httpx.MockTransport(self.provider), **kwargs)

    def provider(self, request):
        self.assertEqual(request.url.host, 'sb.luyou.net')
        if request.url.path.endswith('_jwks'):
            key = jwt.algorithms.RSAAlgorithm.to_jwk(self.key.public_key(), as_dict=True)
            return httpx.Response(200, json={'keys':[dict(key, kid='key', alg='RS256')]})
        if request.url.path.endswith('_userinfo'):
            self.assertTrue(request.headers['Authorization'] == 'Bearer test-access')
            return httpx.Response(200, json={'sub':self.subject, **self.profile})
        self.assertEqual(request.url.path, '/forum_oauth_token')
        self.exchanges += 1
        data = parse_qs(request.content.decode())
        self.assertTrue(data['client_secret'][0] == self.secret)
        self.assertEqual(data['redirect_uri'][0], BASE+CALLBACK)
        flow = self.flows[data['code'][0]]
        challenge = base64.urlsafe_b64encode(hashlib.sha256(data['code_verifier'][0].encode()).digest()).decode().rstrip('=')
        self.assertEqual(challenge, flow['code_challenge'][0])
        if self.bad == 'pkce':
            return httpx.Response(400, json={'error':'invalid_grant'})
        t = int(time.time())
        claims = dict(iss='https://linux.sb', aud='app', sub=self.subject, iat=t, exp=t+600, nonce=flow['nonce'][0])
        if self.bad in claims:
            claims[self.bad] = {'iat':t+3600,'exp':t-3600}.get(self.bad, 'wrong')
        signed = jwt.encode(claims, self.other if self.bad == 'signature' else self.key,
                            algorithm='RS256', headers={'kid':'key'})
        return httpx.Response(200, json={'access_token':'test-access', 'token_type':'Bearer', 'id_token':signed})

    def start(self, client=None, bind=None, **values):
        response = (client or self.client).post(PREFIX+'/start', json={'action':'bind' if bind else 'login', **values},
                                              headers={'X-Member-CSRF':bind or ''})
        self.assertEqual(response.status_code, 200)
        url = response.json()['url']
        self.assertNotIn(self.secret, url)
        flow = parse_qs(urlsplit(url).query)
        self.assertEqual(flow['code_challenge_method'], ['S256'])
        code = secrets.token_hex(12)
        self.flows[code] = flow
        return {'state':flow['state'][0], 'code':code}

    def finish(self, params, client=None):
        response = (client or self.client).get(CALLBACK, params=params)
        self.assertEqual(response.status_code, 303)
        self.assertEqual(response.headers['referrer-policy'], 'no-referrer')
        self.assertNotIn(params['state'], response.headers['location'])
        return response.headers['location']

    def email_login(self, client):
        challenge = client.post('/api/member/code', json={'email':'old@example.com'}).json()['challenge']
        code = re.search(r'\d{6}', self.mail[-1]['body'])[0]
        return client.post('/api/member/verify', json={'challenge':challenge, 'code':code}).json()

    def count(self, table):
        with self.db.connect() as con:
            return con.execute('SELECT COUNT(*) FROM '+table).fetchone()[0]

    def test_first_repeat_and_concurrent_invite(self):
        original = self.email_login(self.browser())['member']['id']
        browsers = [self.browser(), self.client]
        codes = [self.start(c, invite_code=original, next='lottery.html') for c in browsers]
        with ThreadPoolExecutor(2) as pool:
            self.assertEqual(list(pool.map(self.finish, codes, browsers)), ['/lottery.html']*2)
        center = self.client.get('/api/member/center').json()
        self.assertEqual(center['member']['name'], '论坛用户')
        self.assertEqual(center['linuxsb']['picture'], self.profile['picture'])
        self.assertEqual(center['member']['balance'], 30)
        self.assertEqual(self.count('member_invites'), 1)
        self.assertEqual(self.count('member_accounts'), 2)
        self.assertEqual(self.count('member_ledger'), 3)
        self.assertEqual(self.count('member_linuxsb'), 1)
        self.assertEqual(self.client.post('/api/member/code', json={'email':self.profile['email']}).status_code, 422)
        self.assertIn('expired', self.finish(codes[1]))

    def test_bind_requires_csrf_and_active_session_then_rotates(self):
        auth = self.email_login(self.client)
        old = self.client.cookies[COOKIE]
        self.assertEqual(self.client.post(PREFIX+'/start', json={'action':'bind'}).status_code, 403)
        pending = self.start(bind=auth['csrf'])
        self.client.cookies.delete(COOKIE)
        self.assertEqual(self.finish(pending), '/points.html?sb=bound')
        self.assertNotEqual(old, self.client.cookies[COOKIE])
        self.assertEqual(self.count('member_sessions'), 1)
        self.assertEqual(self.count('member_ledger'), 1)
        other = self.browser()
        self.assertEqual(self.finish(self.start(other), other), '/points.html')
        self.assertEqual(other.get('/api/member/session').json()['member'], auth['member'])
        self.assertEqual(self.count('member_accounts'), 1)

    def test_logout_invalidates_pending_bind(self):
        auth = self.email_login(self.client)
        params = self.start(bind=auth['csrf'])
        self.client.post('/api/member/logout', json={}, headers={'X-Member-CSRF':auth['csrf']})
        self.assertIn('expired', self.finish(params))
        self.assertEqual(self.count('member_linuxsb'), 0)
        self.assertEqual(self.count('member_sessions'), 0)

    def test_state_browser_expiry_cancel_replay(self):
        first, second = self.start(), self.start()
        self.assertIn('expired', self.finish(first, self.browser()))
        self.assertIn('cancelled', self.finish(dict(first, error='access_denied')))
        self.assertIn('expired', self.finish(first))
        with self.db.connect(write=True) as con:
            con.execute('UPDATE member_oauth_flows SET expires=0')
        self.assertIn('expired', self.finish(second))
        self.assertEqual(self.exchanges, 0)

    def test_failed_verification_never_creates_account(self):
        for bad in ['iss','aud','iat','exp','nonce','sub','signature','pkce']:
            with self.subTest(bad=bad):
                self.bad = bad
                self.assertIn('failed', self.finish(self.start()))
        self.assertEqual(self.count('member_accounts'), 0)
        self.assertEqual(self.count('member_sessions'), 0)

    def test_no_email_merge_or_rebinding_and_disabled_login(self):
        self.assertEqual(self.finish(self.start(next='//external.com')), '/points.html')
        other = self.browser()
        self.subject = 'subject-2'
        self.assertIn('conflict', self.finish(self.start(other), other))
        self.subject = 'subject-1'
        with self.db.connect(write=True) as con:
            con.execute('UPDATE member_accounts SET enabled=0')
        self.assertIn('disabled', self.finish(self.start(other), other))
        auth = self.email_login(other)
        self.assertIn('conflict', self.finish(self.start(other, bind=auth['csrf']), other))
        self.assertEqual(self.count('member_linuxsb'), 1)
        self.assertEqual(self.count('member_accounts'), 2)

    def test_missing_email_and_wrong_origin(self):
        self.profile.clear()
        self.assertEqual(self.finish(self.start()), '/points.html')
        self.assertTrue(self.client.get('/api/member/session').json()['member']['email'].endswith('@linuxsb.invalid'))
        with TestClient(self.app, base_url='http://localhost:8767') as other:
            self.assertFalse(other.get('/api/member/catalog').json()['linuxsb'])
            self.assertEqual(other.post(PREFIX+'/start',json={'action':'login'}).status_code,503)
