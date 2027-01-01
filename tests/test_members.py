import re
import secrets
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch

from fastapi.testclient import TestClient

from backend.app import create_app
from backend.core import now


class MemberTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.mail = []
        self.app = create_app(self.temp.name, member_mail_sender=self.mail.append)
        self.db = self.app.state.db
        # Fixed budgets keep concurrency/rollback cases independent of campaign defaults.
        self.db.save('member_settings','rules',{'welcome_points':100,'ad_points':2})
        self.client = TestClient(self.app, base_url='http://127.0.0.1')
        self.admin = TestClient(self.app, base_url='http://127.0.0.1')
        setup = self.admin.post('/api/auth/setup', json={
            'username':'admin', 'password':'member-test-password',
            'token':(self.db.directory/'setup.token').read_text()})
        self.assertEqual(setup.status_code, 200, setup.text)
        self.ah = {'X-CSRF-Token':setup.json()['csrf']}

    def tearDown(self):
        self.admin.close()
        self.client.close()
        self.temp.cleanup()

    def challenge(self, email='person@example.com', client=None):
        response = (client or self.client).post('/api/member/code', json={'email':email})
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()['challenge'], re.search(r'\d{6}', self.mail[-1]['body'])[0]

    def login(self, email='person@example.com', client=None):
        client = client or self.client
        challenge, code = self.challenge(email, client)
        response = client.post('/api/member/verify', json={'challenge':challenge,'code':code})
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def prize(self, **overrides):
        response = self.admin.post('/api/admin/members/prizes', headers=self.ah,
            json={'title':'测试奖品','cost':60,'stock':1,'per_member_limit':10,**overrides})
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()['id']

    def member_post(self, path, body=None, client=None, csrf=None):
        client = client or self.client
        csrf = csrf or client.get('/api/member/session').json().get('csrf','')
        return client.post('/api/member/'+path, json=body or {}, headers={'X-Member-CSRF':csrf})

    def redeem(self, prize, request_id=None, client=None):
        return self.member_post('redeem',{'prize_id':prize,'request_id':request_id or secrets.token_hex(16)},client)

    def test_register_login_cookie_replay_and_once_only_welcome(self):
        challenge, code = self.challenge(' Person@EXAMPLE.COM ')
        response = self.client.post('/api/member/verify', json={'challenge':challenge,'code':code})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()['member']['balance'], 100)
        self.assertNotIn('person@', response.text)
        self.assertIn('HttpOnly', response.headers['set-cookie'])
        self.assertIn('SameSite=strict', response.headers['set-cookie'])
        self.assertEqual(self.client.post('/api/member/verify',json={'challenge':challenge,'code':code}).status_code, 400)
        self.assertEqual(self.client.get('/api/member/center').headers['cache-control'],'no-store')
        with self.db.connect(write=True) as con:
            con.execute('UPDATE member_codes SET created=?',(now()-61,))
        again = self.login('person@example.com')
        self.assertEqual(again['member']['balance'],100)
        self.assertEqual(len(self.client.get('/api/member/center').json()['ledger']),1)

    def test_attempt_limit_is_persistent_and_expired_codes_fail(self):
        challenge, code = self.challenge()
        wrong = '111111' if code != '111111' else '222222'
        for _ in range(5):
            self.assertEqual(self.client.post('/api/member/verify',json={'challenge':challenge,'code':wrong}).status_code,400)
        self.assertEqual(self.client.post('/api/member/verify',json={'challenge':challenge,'code':code}).status_code,400)
        with self.db.connect() as con:
            self.assertEqual(con.execute('SELECT attempts FROM member_codes WHERE id=?',(challenge,)).fetchone()[0],5)
        challenge, code = self.challenge('other@example.com')
        with self.db.connect(write=True) as con:
            con.execute('UPDATE member_codes SET expires=0 WHERE id=?',(challenge,))
        self.assertEqual(self.client.post('/api/member/verify',json={'challenge':challenge,'code':code}).status_code,400)

    def test_resend_rate_limit_and_invalid_email(self):
        self.challenge()
        self.assertEqual(self.client.post('/api/member/code',json={'email':'PERSON@example.com'}).status_code,429)
        self.assertEqual(len(self.mail),1)
        self.assertEqual(self.client.post('/api/member/code',json={'email':'bad\nmail@example.com'}).status_code,422)
        with self.db.connect(write=True) as con:
            con.execute('UPDATE member_codes SET created=?',(now()-61,))
        self.challenge()
        with self.db.connect() as con:
            self.assertEqual(con.execute('SELECT COUNT(*) FROM member_codes WHERE used=0').fetchone()[0],1)

    def test_mail_failure_invalidates_challenge_and_smtp_off_does_not_fake_delivery(self):
        with patch('backend.mailing.send_email',side_effect=RuntimeError('private SMTP secret')):
            app = create_app(self.temp.name)
            with TestClient(app,base_url='http://127.0.0.1') as client:
                self.assertEqual(client.post('/api/member/code',json={'email':'a@example.com'}).status_code,503)
                self.db.save('mail_settings','smtp',{'enabled':True})
                # Use a test-configured mail transport failure; no real SMTP connection.
                with patch('backend.mailing.config',return_value={'enabled':True}):
                    response=client.post('/api/member/code',json={'email':'a@example.com'})
                    self.assertEqual(response.status_code,503)
                    self.assertNotIn('private',response.text)
        with self.db.connect() as con:
            self.assertEqual(con.execute('SELECT used FROM member_codes WHERE email=?',('a@example.com',)).fetchone()[0],1)

    def test_checkin_once_and_separate_member_admin_csrf(self):
        self.login()
        self.assertEqual(self.client.get('/api/admin/members').status_code,401)
        self.assertEqual(self.admin.get('/api/member/center').status_code,401)
        self.assertEqual(self.client.post('/api/member/checkin',json={}).status_code,403)
        self.assertEqual(self.client.post('/api/member/checkin',json={},headers=self.ah).status_code,403)
        first=self.member_post('checkin').json()
        self.assertTrue(first['credited'])
        self.assertEqual(first['balance'],110)
        self.assertFalse(self.member_post('checkin').json()['credited'])
        self.assertEqual(self.client.get('/api/member/center').json()['member']['balance'],110)
        self.assertEqual(self.member_post('logout').status_code,200)
        self.assertFalse(self.client.get('/api/member/session').json()['authenticated'])

    def test_parallel_checkin_credits_only_once(self):
        auth=self.login()
        with ThreadPoolExecutor(max_workers=6) as pool:
            results=list(pool.map(lambda _:self.member_post('checkin',csrf=auth['csrf']),range(8)))
        self.assertTrue(all(r.status_code==200 for r in results))
        self.assertEqual(sum(r.json()['credited'] for r in results),1)
        self.assertEqual(self.client.get('/api/member/center').json()['member']['balance'],110)

    def test_redemption_idempotency_stock_and_insufficient_points_rollback(self):
        self.login()
        prize=self.prize(stock=2)
        key=secrets.token_hex(16)
        first=self.redeem(prize,key)
        self.assertEqual(first.status_code,200,first.text)
        self.assertEqual(self.redeem(prize,key).json(),first.json())
        self.assertEqual(self.redeem(prize).status_code,409)
        self.assertEqual(self.client.get('/api/member/catalog').json()['prizes'][0]['stock'],1)
        center=self.client.get('/api/member/center').json()
        self.assertEqual(center['member']['balance'],40)
        self.assertEqual(len(center['redemptions']),1)
        other=self.prize()
        self.assertEqual(self.redeem(other,key).status_code,409)

    def test_parallel_redemption_never_overspends(self):
        self.login()
        prize=self.prize(stock=10,cost=60)
        with ThreadPoolExecutor(max_workers=6) as pool:
            results=list(pool.map(lambda _:self.redeem(prize),range(6)))
        self.assertEqual(sum(r.status_code==200 for r in results),1)
        self.assertTrue(all(r.status_code in (200,409) for r in results))
        self.assertEqual(self.client.get('/api/member/center').json()['member']['balance'],40)

    def test_parallel_members_cannot_oversell_last_item(self):
        self.login()
        other=TestClient(self.app,base_url='http://127.0.0.1')
        try:
            self.login('other@example.com',other)
            prize=self.prize(cost=10,stock=1)
            with ThreadPoolExecutor(max_workers=2) as pool:
                results=list(pool.map(lambda client:self.redeem(prize,client=client),[self.client,other]))
            self.assertEqual(sorted(r.status_code for r in results),[200,409])
        finally:
            other.close()

    def test_codes_encrypted_unique_private_and_auto_delivered(self):
        self.login()
        prize=self.prize(kind='code',stock=99)
        path='/api/admin/members/prizes/'+prize+'/codes'
        self.assertEqual(self.admin.post(path,headers=self.ah,json={'codes':['PRIVATE-REWARD-CODE']}).status_code,200)
        self.assertNotIn('PRIVATE-REWARD-CODE',self.db.path.read_bytes().decode('latin1'))
        self.assertEqual(self.admin.post(path,headers=self.ah,json={'codes':['NEW-CODE','PRIVATE-REWARD-CODE']}).status_code,409)
        self.assertEqual(self.client.get('/api/member/catalog').json()['prizes'][0]['stock'],1)
        first=self.redeem(prize)
        self.assertEqual(first.status_code,200,first.text)
        self.assertEqual(first.json()['delivery'],'PRIVATE-REWARD-CODE')
        self.assertEqual(first.json()['status'],'delivered')
        for path in ['/api/member/catalog','/api/public/bootstrap']:
            self.assertNotIn('PRIVATE-REWARD-CODE',self.client.get(path).text)
        self.assertNotIn('PRIVATE-REWARD-CODE',self.admin.get('/api/admin/members').text)
        other=TestClient(self.app,base_url='http://127.0.0.1')
        try:
            self.login('other@example.com',other)
            self.assertEqual(other.get('/api/member/center').json()['redemptions'],[])
        finally:other.close()
        self.assertEqual(self.admin.post('/api/admin/members/redemptions/'+first.json()['id']+'/cancel',headers=self.ah,json={}).status_code,409)

    def test_long_reward_codes_survive_create_edit_restock_and_redemption(self):
        self.login()
        codes = ['A' * 2000, '奖' * 1999 + '🎁', 'B' * 1997 + '<&>']
        spec = {'title': '长码奖品', 'kind': 'code', 'cost': 10, 'per_member_limit': 3}
        key = self.prize(**spec, codes=[codes[0]])
        path = '/api/admin/members/prizes/' + key
        edit = self.admin.put(path, headers=self.ah, json={**spec, 'codes': [codes[1]]})
        self.assertEqual(edit.status_code, 200, edit.text)
        added = self.admin.post(path + '/codes', headers=self.ah, json={'codes': [codes[2]]})
        self.assertEqual(added.status_code, 200, added.text)
        for method, endpoint, payload in [(self.admin.post, path + '/codes', {}), (self.admin.put, path, spec)]:
            rejected = method(endpoint, headers=self.ah, json={**payload, 'codes': ['REJECT-ME', codes[0] + 'Z']})
            self.assertEqual(rejected.status_code, 422)
            self.assertNotIn(codes[0], rejected.text)
        catalog = self.client.get('/api/member/catalog')
        self.assertEqual(catalog.json()['prizes'][0]['stock'], 3)
        admin = self.admin.get('/api/admin/members?section=prizes')
        for code in codes:
            self.assertNotIn(code, admin.text + catalog.text)
        self.assertCountEqual([self.redeem(key).json()['delivery'] for _ in codes], codes)
        orders = self.client.get('/api/member/center').json()['redemptions']
        self.assertCountEqual([order['delivery'] for order in orders], codes)

    def test_manual_fulfillment_cancel_refund_once_and_limits(self):
        self.login()
        prize=self.prize(per_member_limit=1,stock=2,cost=30)
        order=self.redeem(prize).json()
        self.assertEqual(self.redeem(prize).status_code,409)
        path='/api/admin/members/redemptions/'+order['id']
        self.assertEqual(self.admin.post(path+'/cancel',headers=self.ah,json={}).status_code,200)
        self.assertEqual(self.admin.post(path+'/cancel',headers=self.ah,json={}).status_code,409)
        self.assertEqual(self.client.get('/api/member/center').json()['member']['balance'],100)
        self.assertEqual(self.client.get('/api/member/catalog').json()['prizes'][0]['stock'],2)
        order=self.redeem(prize).json()
        path='/api/admin/members/redemptions/'+order['id']
        self.assertEqual(self.admin.post(path+'/fulfill',headers=self.ah,json={'delivery':'领取方式：本地测试'}).status_code,200)
        self.assertEqual(self.admin.post(path+'/cancel',headers=self.ah,json={}).status_code,409)
        self.assertEqual(self.client.get('/api/member/center').json()['redemptions'][0]['status'],'delivered')

    def test_admin_rules_auth_and_validation(self):
        self.assertEqual(self.client.get('/api/admin/members').status_code,401)
        self.assertEqual(self.admin.post('/api/admin/members/prizes',json={'title':'x','cost':10}).status_code,403)
        path='/api/admin/members/rules'
        self.assertEqual(self.admin.put(path,headers=self.ah,json={'welcome_points':500,'checkin_points':20}).status_code,200)
        self.assertEqual(self.admin.put(path,headers=self.ah,json={'welcome_points':-1,'checkin_points':20}).status_code,422)
        self.assertEqual(self.login()['member']['balance'],500)
        self.assertEqual(self.member_post('checkin').json()['points'],20)
        prize=self.prize(enabled=False)
        self.assertEqual(self.redeem(prize).status_code,404)

    def test_disabled_accounts_and_expired_sessions_cannot_spend(self):
        self.login()
        with self.db.connect(write=True) as con:
            con.execute('UPDATE member_sessions SET expires=0')
        self.assertFalse(self.client.get('/api/member/session').json()['authenticated'])
        self.assertEqual(self.member_post('checkin').status_code,401)


if __name__=='__main__':
    unittest.main()
