import hashlib
import json
import re
import secrets
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from unittest.mock import patch

from fastapi.testclient import TestClient

from backend.app import create_app
from backend import lottery
from backend.core import now


class LotteryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.mail = []
        self.app = create_app(self.temp.name, member_mail_sender=self.mail.append)
        self.db = self.app.state.db
        self.db.save('member_settings', 'rules', {'welcome_points': 100})
        self.admin = TestClient(self.app, base_url='http://127.0.0.1')
        result = self.admin.post('/api/auth/setup', json={'username': 'admin', 'password': 'lottery-test-password', 'token': (self.db.directory/'setup.token').read_text()})
        self.assertEqual(result.status_code, 200, result.text)
        self.ah = {'X-CSRF-Token': result.json()['csrf']}
        self.clients = [self.admin]
        self.member = self.login('one@example.com')

    def tearDown(self):
        for client in self.clients:
            client.close()
        self.temp.cleanup()

    def login(self, email):
        client = TestClient(self.app, base_url='http://127.0.0.1')
        self.clients.append(client)
        response = client.post('/api/member/code', json={'email': email})
        self.assertEqual(response.status_code, 200, response.text)
        code = re.search(r'\d{6}', self.mail[-1]['body'])[0]
        response = client.post('/api/member/verify', json={'challenge': response.json()['challenge'], 'code': code})
        self.assertEqual(response.status_code, 200, response.text)
        return client

    def spec(self, **changes):
        clock = now()
        iso = lambda value: datetime.fromtimestamp(value, timezone.utc).isoformat()
        return {'title': '周末幸运补给', 'prize_title': '$100 API Key', 'prize_value': '$100',
                'prize_count': 2, 'points': 20, 'per_member_limit': 3, 'ticket_limit': 100,
                'delivery_kind': 'manual', 'automatic': False, 'unique_winners': True,
                'opens_at': iso(clock-60), 'closes_at': iso(clock+120), 'draw_at': iso(clock+180),
                'reveal_at': iso(clock+240), **changes}

    def create(self, publish=True, **changes):
        response = self.admin.post('/api/admin/lottery/rounds', headers=self.ah, json=self.spec(**changes))
        self.assertEqual(response.status_code, 200, response.text)
        key = response.json()['id']
        if publish:
            response = self.admin.post('/api/admin/lottery/rounds/'+key+'/publish', headers=self.ah, json={'version': 1})
            self.assertEqual(response.status_code, 200, response.text)
        return key

    def member_post(self, path, body, client=None):
        client = client or self.member
        csrf = client.get('/api/member/session').json()['csrf']
        return client.post('/api/member/lottery/'+path, json=body, headers={'X-Member-CSRF': csrf})

    def join(self, key, quantity=1, request_id=None, client=None, expected_points=20):
        return self.member_post(key+'/join', {'quantity': quantity, 'request_id': request_id or secrets.token_hex(16), 'expected_points': expected_points}, client)

    def detail(self, key):
        return self.member.get('/api/public/lottery/'+key).json()

    def balance(self, client=None):
        return (client or self.member).get('/api/member/lottery').json()['balance']

    def test_draft_privacy_publish_lock_and_schedule_validation(self):
        key = self.create(False)
        self.assertIsNone(self.member.get('/api/public/lottery').json()['current'])
        self.assertEqual(self.member.get('/api/public/lottery/'+key).status_code, 404)
        self.assertEqual(self.join(key).status_code, 409)
        updated = self.spec(title='已编辑', version=1)
        self.assertEqual(self.admin.put('/api/admin/lottery/rounds/'+key, headers=self.ah, json=updated).status_code, 200)
        self.assertEqual(self.admin.post('/api/admin/lottery/rounds/'+key+'/publish', headers=self.ah, json={'version':1}).status_code, 409)
        self.assertEqual(self.admin.post('/api/admin/lottery/rounds/'+key+'/publish', headers=self.ah, json={'version':2}).status_code, 200)
        self.assertEqual(self.admin.put('/api/admin/lottery/rounds/'+key, headers=self.ah, json=self.spec(version=3)).status_code, 409)
        self.assertNotIn('seed', self.detail(key))
        self.assertEqual(self.member.get('/api/public/lottery/'+key+'/proof').status_code, 409)
        base = self.spec()
        for change in ({'opens_at':base['closes_at']}, {'opens_at':'2026-12-10T10:00:00'}, {'sponsor_url':'javascript:alert(1)'}, {'prize_count':101}):
            self.assertEqual(self.admin.post('/api/admin/lottery/rounds', headers=self.ah, json=base | change).status_code, 422)

    def test_join_debits_once_and_rejects_replay_with_different_parameters(self):
        key = self.create()
        request_id = secrets.token_hex(16)
        first = self.join(key, 2, request_id)
        self.assertEqual(first.status_code, 200, first.text)
        self.assertEqual(first.json()['numbers'], [1, 2])
        self.assertEqual(self.balance(), 60)
        again = self.join(key, 2, request_id)
        self.assertEqual(again.json()['numbers'], [1, 2])
        self.assertTrue(again.json()['replayed'])
        self.assertEqual(self.balance(), 60)
        self.assertEqual(self.join(key, 1, request_id).status_code, 409)
        self.assertEqual(self.join(key, 1, expected_points=10).status_code, 409)
        self.assertEqual(self.detail(key)['tickets'], 2)

    def test_concurrent_member_cap_and_total_cap_do_not_oversell(self):
        key = self.create(per_member_limit=1, prize_count=1, ticket_limit=2)
        with ThreadPoolExecutor(max_workers=6) as pool:
            results = list(pool.map(lambda _: self.join(key), range(6)))
        self.assertEqual(sum(response.status_code == 200 for response in results), 1)
        self.assertEqual(self.balance(), 80)
        second = self.login('two@example.com')
        third = self.login('three@example.com')
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(lambda client: self.join(key, client=client), (second, third)))
        self.assertEqual(sum(response.status_code == 200 for response in results), 1)
        self.assertEqual(self.detail(key)['tickets'], 2)
        self.assertEqual(sorted([self.balance(second), self.balance(third)]), [80, 100])

    def test_concurrent_same_request_and_insufficient_balance_are_atomic(self):
        key = self.create(points=60, per_member_limit=5)
        request_id = secrets.token_hex(16)
        with ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(lambda _: self.join(key, request_id=request_id, expected_points=60), range(4)))
        self.assertTrue(all(response.status_code == 200 for response in results))
        self.assertEqual(self.balance(), 40)
        self.assertEqual(self.detail(key)['tickets'], 1)
        self.assertEqual(self.join(key, expected_points=60).status_code, 409)
        self.assertEqual(self.balance(), 40)
        self.assertEqual(self.detail(key)['tickets'], 1)

    def test_login_csrf_disabled_accounts_and_round_boundaries(self):
        key = self.create()
        body={'quantity':1,'request_id':secrets.token_hex(16),'expected_points':20}
        anonymous=TestClient(self.app,base_url='http://127.0.0.1');self.clients.append(anonymous)
        self.assertEqual(anonymous.post('/api/member/lottery/'+key+'/join',json=body).status_code,401)
        self.assertEqual(self.member.post('/api/member/lottery/'+key+'/join',json=body).status_code,403)
        with patch('backend.lottery.now',return_value=self.detail(key)['closes_at']):
            self.assertEqual(self.join(key).status_code,409)
        with self.db.connect(write=True) as con:
            con.execute("UPDATE member_accounts SET enabled=0 WHERE email='one@example.com'")
        csrf='invalid'
        self.assertEqual(self.member.post('/api/member/lottery/'+key+'/join',json=body,headers={'X-Member-CSRF':csrf}).status_code,401)
        self.assertEqual(anonymous.get('/api/admin/lottery').status_code,401)

    def test_cancel_refunds_exactly_once_and_leaves_history(self):
        key=self.create();self.assertEqual(self.join(key,2).status_code,200)
        self.assertEqual(self.balance(),60)
        path='/api/admin/lottery/rounds/'+key+'/cancel'
        self.assertEqual(self.admin.post(path,headers=self.ah,json={'version':2}).status_code,422)
        for _ in range(2):
            self.assertEqual(self.admin.post(path,headers=self.ah,json={'version':2,'reason':'奖品需要调整'}).status_code,200)
        self.assertEqual(self.balance(),100)
        self.assertEqual(self.detail(key)['status'],'cancelled')
        self.assertEqual(self.join(key).status_code,409)
        entries=self.member.get('/api/member/lottery').json()['entries']
        self.assertTrue(all(entry['result']=='cancelled' for entry in entries))
        with self.db.connect() as con:
            self.assertEqual(con.execute("SELECT COUNT(*) FROM member_ledger WHERE event_key LIKE 'lottery-refund:%'").fetchone()[0],1)

    def test_auto_codes_private_until_reveal_and_proof_reproduces_results(self):
        codes=['PRIVATE-LOTTERY-CODE-A','PRIVATE-LOTTERY-CODE-B']
        key=self.create(delivery_kind='code',codes=codes)
        self.join(key,2)
        other=self.login('other@example.com');self.join(key,client=other)
        detail=self.detail(key)
        early=self.admin.post('/api/admin/lottery/rounds/'+key+'/draw',headers=self.ah,json={'version':2})
        self.assertEqual(early.status_code,409)
        with patch('backend.lottery.now',return_value=detail['draw_at']):
            self.assertEqual(lottery.draw(self.db,key)['winners'],2)
            hidden=self.member.get('/api/public/lottery/'+key)
            self.assertEqual(hidden.json()['winners'],[])
            self.assertNotIn('seed',hidden.json())
            self.assertTrue(all(entry['delivery']=='' for entry in self.member.get('/api/member/lottery').json()['entries']))
            self.assertEqual(self.member.get('/api/public/lottery/'+key+'/proof').status_code,409)
        with patch('backend.lottery.now',return_value=detail['reveal_at']):
            proof=self.member.get('/api/public/lottery/'+key+'/proof').json()
            self.assertEqual(hashlib.sha256(proof['seed'].encode()).hexdigest(),proof['commitment'])
            raw=json.dumps(proof['tickets'],separators=(',',':'),sort_keys=True).encode()
            self.assertEqual(hashlib.sha256(raw).hexdigest(),proof['snapshot_hash'])
            self.assertEqual(lottery.winning_numbers(proof['tickets'],proof['seed'],proof['snapshot_hash'],2,True),proof['winning_numbers'])
            public=self.member.get('/api/public/lottery/'+key).text
            self.assertNotIn('example.com',public)
            self.assertTrue(all(code not in public for code in codes))
            mine=self.member.get('/api/member/lottery').json()['entries']
            theirs=other.get('/api/member/lottery').json()['entries']
            deliveries=[entry['delivery'] for entry in mine+theirs if entry['result']=='won']
            self.assertEqual(set(deliveries),set(codes))
            self.assertEqual(len([entry for entry in mine if entry['result']=='won']),1)
            self.assertTrue(lottery.draw(self.db,key)['already_drawn'])
            self.assertEqual(self.admin.post('/api/admin/lottery/rounds/'+key+'/cancel',headers=self.ah,json={'version':3,'reason':'不能重抽'}).status_code,409)
        with self.db.connect() as con:
            stored = json.dumps([tuple(row) for row in con.execute('SELECT * FROM lottery_rewards')])
            self.assertTrue(all(code not in stored for code in codes))

    def test_code_import_rollback_insufficient_pool_and_manual_delivery(self):
        key=self.create(False,delivery_kind='code',codes=['ONE-SECRET-CODE'])
        self.assertEqual(self.admin.post('/api/admin/lottery/rounds/'+key+'/publish',headers=self.ah,json={'version':1}).status_code,409)
        duplicate=self.admin.post('/api/admin/lottery/rounds',headers=self.ah,json=self.spec(delivery_kind='code',codes=['NEW-CODE','ONE-SECRET-CODE']))
        self.assertEqual(duplicate.status_code,409)
        with self.db.connect() as con:
            self.assertEqual(con.execute('SELECT COUNT(*) FROM lottery_rounds').fetchone()[0],1)
            self.assertEqual(con.execute('SELECT COUNT(*) FROM lottery_rewards').fetchone()[0],1)
        key=self.create(prize_count=1)
        self.join(key)
        detail=self.detail(key)
        with patch('backend.lottery.now',return_value=detail['reveal_at']):
            lottery.draw(self.db,key)
            data=self.admin.get('/api/admin/lottery',params={'round_id':key}).json()
            win=data['selected']['winners'][0]
            self.assertEqual(win['status'],'pending')
            path='/api/admin/lottery/wins/'+win['id']+'/fulfill'
            self.assertEqual(self.admin.post(path,headers=self.ah,json={'delivery':'独立领取内容'}).status_code,200)
            self.assertEqual(self.admin.post(path,headers=self.ah,json={'delivery':'不能覆盖'}).status_code,409)
            self.assertEqual(self.member.get('/api/member/lottery').json()['entries'][0]['delivery'],'独立领取内容')

    def test_codes_cannot_be_reserved_in_both_reward_inventories(self):
        prize = {'title': '积分兑奖测试', 'cost': 20, 'kind': 'code', 'codes': ['REDEEM-RESERVED']}
        response = self.admin.post('/api/admin/members/prizes', headers=self.ah, json=prize)
        self.assertEqual(response.status_code, 200, response.text)
        response = self.admin.post('/api/admin/lottery/rounds', headers=self.ah,
                                   json=self.spec(delivery_kind='code', codes=['NEW-CODE', 'REDEEM-RESERVED']))
        self.assertEqual(response.status_code, 409, response.text)
        with self.db.connect() as con:
            self.assertEqual(con.execute('SELECT COUNT(*) FROM lottery_rounds').fetchone()[0], 0)
            self.assertEqual(con.execute('SELECT COUNT(*) FROM lottery_rewards').fetchone()[0], 0)
        self.create(False, delivery_kind='code', codes=['LOTTERY-RESERVED'])
        response = self.admin.post('/api/admin/members/prizes', headers=self.ah,
                                   json=prize | {'codes': ['ANOTHER-NEW-CODE', 'LOTTERY-RESERVED']})
        self.assertEqual(response.status_code, 409, response.text)
        with self.db.connect() as con:
            self.assertEqual(con.execute('SELECT COUNT(*) FROM member_prize_codes').fetchone()[0], 1)

    def test_scheduled_round_free_entry_empty_draw_and_automatic_scheduler(self):
        spec=self.spec();key=self.create(points=0,automatic=True,opens_at=spec['closes_at'],closes_at=spec['draw_at'],draw_at=spec['reveal_at'],reveal_at=spec['reveal_at'])
        self.assertEqual(self.detail(key)['status'],'scheduled')
        self.assertEqual(self.join(key,expected_points=0).status_code,409)
        with patch('backend.lottery.now',return_value=self.detail(key)['opens_at']):
            self.assertEqual(self.join(key,expected_points=0).status_code,200)
        self.assertEqual(self.balance(),100)
        target=self.detail(key)['draw_at']
        with patch('backend.lottery.now',return_value=target):
            lottery.draw_due(self.db);lottery.draw_due(self.db)
            self.assertEqual(len(self.detail(key)['winners']),1)
        empty=self.create(automatic=True)
        with patch('backend.lottery.now',return_value=self.detail(empty)['reveal_at']):
            lottery.draw_due(self.db)
            self.assertEqual(self.detail(empty)['winners'],[])
            self.assertEqual(self.detail(empty)['status'],'completed')
