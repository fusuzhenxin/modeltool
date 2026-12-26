import secrets
import tempfile
import unittest
from contextlib import contextmanager
from types import SimpleNamespace
from unittest.mock import patch

from backend.core import now
from backend.app import create_app
from backend.manage import backup, restore
from pathlib import Path
from fastapi.testclient import TestClient
from backend.members import source_address
from tests import test_members as fixtures


class MemberSecurityTests(unittest.TestCase):
    setUp=fixtures.MemberTests.setUp
    tearDown=fixtures.MemberTests.tearDown
    login=fixtures.MemberTests.login
    challenge=fixtures.MemberTests.challenge
    member_post=fixtures.MemberTests.member_post
    prize=fixtures.MemberTests.prize
    redeem=fixtures.MemberTests.redeem

    def test_campaign_defaults_award_thirty_for_signup_and_five_for_qualified_ad_visit(self):
        with tempfile.TemporaryDirectory() as directory:
            app=create_app(directory,member_mail_sender=self.mail.append)
            with TestClient(app,base_url='http://127.0.0.1') as client:
                rules=client.get('/api/member/catalog').json()['rules']
                self.assertEqual((rules['welcome_points'],rules['ad_points'],rules['invite_points']),(30,5,20))
                self.assertEqual(self.login('new-campaign@example.com',client)['member']['balance'],30)
                app.state.db.save('ads','campaign-ad',{'title':'活动赞助商','name':'广告','placement':'hero','enabled':True,'link':'https://example.com','booking_status':'published','starts_at':None,'ends_at':None})
                ad=client.get('/api/public/bootstrap?content_only=true',headers={'Referer':'http://127.0.0.1/points.html'}).json()['ads'][0]
                response=client.post('/api/public/advertising/events',headers={'Origin':'http://127.0.0.1','User-Agent':'Mozilla/5.0 Chrome/130.0'},json={'events':[{'token':ad['tracking_token'],'kind':'click','view_id':secrets.token_hex(16),'page':'/points.html'}]})
                self.assertEqual(response.status_code,200,response.text)
                self.assertEqual(client.get('/api/member/center').json()['member']['balance'],30)
                auth=client.get('/api/member/session').json()
                headers={'X-Member-CSRF':auth['csrf'],'Origin':'http://127.0.0.1','User-Agent':'Mozilla/5.0 Chrome/130.0'}
                visit=client.post('/api/member/ad-visits/start',headers=headers,json={'token':ad['tracking_token'],'view_id':secrets.token_hex(16)})
                self.assertEqual(visit.status_code,200,visit.text)
                key=visit.json()['id']
                self.assertEqual(client.post('/api/member/ad-visits/'+key+'/leave',headers=headers,json={}).status_code,200)
                with patch('backend.members.now',return_value=now()+3.1):
                    returned=client.post('/api/member/ad-visits/'+key+'/return',headers=headers,json={})
                self.assertEqual(returned.status_code,200,returned.text)
                self.assertEqual(returned.json()['points'],5)
                self.assertEqual(client.get('/api/member/center').json()['member']['balance'],35)

    def test_same_gmail_alias_cannot_repeat_registration_rewards_or_resend_limit(self):
        first=self.login('A.L.i.c.e+one@googlemail.com')
        self.assertEqual(self.mail[-1]['recipient'],'alice@gmail.com')
        self.assertEqual(self.client.post('/api/member/code',json={'email':'alice+two@gmail.com'}).status_code,429)
        with self.db.connect(write=True) as con:
            con.execute('UPDATE member_codes SET created=?',(now()-61,))
        second=self.login('alice+two@gmail.com')
        self.assertEqual(second['member']['id'],first['member']['id'])
        self.assertEqual(second['member']['balance'],100)

    def test_ipv6_suffix_rotation_does_not_bypass_address_limits(self):
        request=lambda address:SimpleNamespace(client=SimpleNamespace(host=address))
        self.assertEqual(source_address(request('2001:db8::1')),source_address(request('2001:db8::fabc')))
        self.assertNotEqual(source_address(request('2001:db8::1')),source_address(request('2001:db8:0:1::1')))

    def test_mail_global_hourly_budget_prevents_distributed_mail_bombing(self):
        with self.db.connect(write=True) as con:
            for _ in range(120):
                key=secrets.token_hex(12)
                con.execute('INSERT INTO member_codes(id,email,address,code_hash,created,expires) VALUES(?,?,?,?,?,?)',
                    (key,key+'@example.com',key,'not-a-valid-code',now()-65,now()+500))
        response=self.client.post('/api/member/code',json={'email':'new@example.com'})
        self.assertEqual(response.status_code,429,response.text)
        self.assertEqual(self.mail,[])

    def test_disable_after_authentication_blocks_mutation_inside_transaction(self):
        auth=self.login()
        original=self.db.connect
        triggered=[]
        @contextmanager
        def race(write=False):
            if write and not triggered:
                triggered.append(True)
                with original(write=True) as con:
                    con.execute('UPDATE member_accounts SET enabled=0 WHERE id=?',(auth['member']['id'],))
            with original(write=write) as con:yield con
        with patch.object(self.db,'connect',side_effect=race):
            response=self.member_post('checkin',csrf=auth['csrf'])
        self.assertEqual(response.status_code,401,response.text)
        with original() as con:
            self.assertEqual(con.execute('SELECT balance FROM member_accounts').fetchone()[0],100)

    def test_price_change_requires_new_confirmation_and_does_not_charge(self):
        self.login()
        key=self.prize(cost=20,stock=3)
        response=self.admin.put('/api/admin/members/prizes/'+key,headers=self.ah,json={'title':'新价格','cost':30,'stock':3})
        self.assertEqual(response.status_code,200,response.text)
        response=self.member_post('redeem',{'prize_id':key,'request_id':secrets.token_hex(16),'expected_cost':20})
        self.assertEqual(response.status_code,409,response.text)
        self.assertEqual(self.client.get('/api/member/center').json()['member']['balance'],100)
        self.assertEqual(self.client.get('/api/member/catalog').json()['prizes'][0]['stock'],3)

    def test_stale_prize_editor_cannot_restore_already_redeemed_inventory(self):
        self.login()
        key=self.prize(cost=20,stock=1)
        spec=self.admin.get('/api/admin/members').json()['prizes'][0]
        spec.pop('id');spec['title']='修改标题'
        self.assertEqual(self.redeem(key).status_code,200)
        response=self.admin.put('/api/admin/members/prizes/'+key,headers=self.ah,json=spec)
        self.assertEqual(response.status_code,409,response.text)
        self.assertEqual(self.client.get('/api/member/catalog').json()['prizes'][0]['stock'],0)

    def test_test_plan_cannot_be_lowered_or_claimed_after_one_reply(self):
        self.login()
        spec={'task_id':'planned_test_123','kind':'ability','required_successes':5}
        response=self.member_post('tests/start',spec)
        self.assertEqual(response.status_code,200,response.text)
        key=response.json()['id']
        self.assertEqual(self.member_post('tests/start',spec|{'required_successes':1}).status_code,409)
        with self.db.connect(write=True) as con:
            con.execute('UPDATE member_tests SET successes=1 WHERE id=?',(key,))
        self.assertEqual(self.member_post('tests/'+key+'/complete').status_code,409)
        with self.db.connect(write=True) as con:
            con.execute('UPDATE member_tests SET successes=5 WHERE id=?',(key,))
        self.assertEqual(self.member_post('tests/'+key+'/complete').json()['points'],5)
        self.assertEqual(self.member_post('tests/'+key+'/complete').json()['points'],0)

    def test_backup_restore_revokes_member_sessions_codes_and_test_proofs(self):
        self.login()
        self.member_post('tests/start',{'task_id':'restore_test_plan','kind':'ability'})
        self.challenge('pending@example.com')
        with tempfile.TemporaryDirectory() as folder:
            archive=Path(folder)/'backup.zip';target=Path(folder)/'restored'
            backup(self.db,archive)
            restore(archive,target)
            app=create_app(target,member_mail_sender=self.mail.append)
            with TestClient(app,base_url='http://127.0.0.1') as restored:
                restored.cookies.update(self.client.cookies)
                self.assertFalse(restored.get('/api/member/session').json()['authenticated'])
                with app.state.db.connect() as con:
                    for table in ('member_sessions','member_codes','member_tests'):
                        self.assertEqual(con.execute('SELECT COUNT(*) FROM '+table).fetchone()[0],0)
                    self.assertEqual(con.execute('SELECT COUNT(*) FROM member_accounts').fetchone()[0],1)
                    self.assertEqual(con.execute('SELECT balance FROM member_accounts').fetchone()[0],100)
