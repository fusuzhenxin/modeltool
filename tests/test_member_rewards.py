import asyncio
import json
import queue
import re
import secrets
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch
from types import SimpleNamespace

from fastapi.responses import Response
from fastapi.testclient import TestClient

from backend.core import now
from backend.proxy import live_events, observe_success
from tests import test_members as member_helpers


class RewardTests(unittest.TestCase):
    setUp=member_helpers.MemberTests.setUp
    tearDown=member_helpers.MemberTests.tearDown
    challenge=member_helpers.MemberTests.challenge
    login=member_helpers.MemberTests.login
    prize=member_helpers.MemberTests.prize
    member_post=member_helpers.MemberTests.member_post
    redeem=member_helpers.MemberTests.redeem

    def referred_login(self,email,inviter):
        client=TestClient(self.app,base_url='http://127.0.0.1')
        response=client.post('/api/member/code',json={'email':email,'invite_code':inviter})
        self.assertEqual(response.status_code,200,response.text)
        response=client.post('/api/member/verify',json={'challenge':response.json()['challenge'],'code':re.search(r'\d{6}',self.mail[-1]['body'])[0]})
        self.assertEqual(response.status_code,200,response.text)
        client.close()
        return response.json()

    def test_invite_twenty_only_after_first_verified_registration(self):
        inviter=self.login()['member']['id']
        self.referred_login('friend@example.com',inviter)
        center=self.client.get('/api/member/center').json()
        self.assertEqual(center['member']['balance'],120)
        self.assertEqual((center['invite_total'],center['invite_earned']),(1,20))
        self.assertNotIn('friend@',json.dumps(center))
        with self.db.connect(write=True) as con:
            con.execute('UPDATE member_codes SET created=?',(now()-61,))
        self.referred_login('FRIEND@example.com',inviter)
        self.assertEqual(self.client.get('/api/member/center').json()['invite_total'],1)
        report=self.admin.get('/api/admin/members?section=invitations').json()
        self.assertEqual(report['invitations'][0]['invitee_email'],'friend@example.com')
        self.assertEqual(report['invitations'][0]['inviter_email'],'person@example.com')
        self.assertEqual(self.client.get('/api/admin/members?section=invitations').status_code,401)

    def test_invite_limit_invalid_code_and_no_reward_for_existing_accounts(self):
        inviter=self.login()['member']['id']
        self.admin.put('/api/admin/members/rules',headers=self.ah,json={'welcome_points':100,'checkin_points':10,'invite_daily_limit':1})
        self.referred_login('friend1@example.com',inviter)
        self.referred_login('friend2@example.com',inviter)
        center=self.client.get('/api/member/center').json()
        self.assertEqual((center['invite_total'],center['invite_earned']),(2,20))
        self.assertEqual(self.client.post('/api/member/code',json={'email':'invalid@example.com','invite_code':'0'*24}).status_code,400)
        # An established account cannot later attribute itself to another invitation.
        other=self.referred_login('friend3@example.com',inviter)['member']['id']
        with self.db.connect(write=True) as con:
            con.execute('UPDATE member_codes SET created=?',(now()-61,))
        self.referred_login('person@example.com',other)
        with self.db.connect() as con:
            self.assertEqual(con.execute('SELECT COUNT(*) FROM member_invites WHERE invitee_id=?',(inviter,)).fetchone()[0],0)

    def test_profile_awarded_once_and_admin_can_review_disable_with_audit(self):
        auth=self.login();key=auth['member']['id']
        response=self.client.put('/api/member/profile',headers={'X-Member-CSRF':auth['csrf']},json={'name':'探索用户','bio':'喜欢 AI 工具'})
        self.assertEqual(response.json()['points'],10)
        self.assertEqual(self.client.put('/api/member/profile',headers={'X-Member-CSRF':auth['csrf']},json={'name':'新昵称','bio':'新的简介'}).json()['points'],0)
        self.assertEqual(self.client.put('/api/member/profile',json={'name':'无权限','bio':'x'}).status_code,403)
        detail=self.admin.get('/api/admin/members/accounts/'+key).json()
        self.assertEqual((detail['email'],detail['name'],detail['bio']),('person@example.com','新昵称','新的简介'))
        edit={'name':'后台修改昵称','bio':'修改简介','enabled':False,'reason':'账号审核停用'}
        self.assertEqual(self.admin.put('/api/admin/members/accounts/'+key,headers=self.ah,json=edit).status_code,200)
        self.assertFalse(self.client.get('/api/member/session').json()['authenticated'])
        with self.db.connect() as con:
            self.assertTrue(con.execute("SELECT 1 FROM audit WHERE target=? AND action LIKE 'member_updated:%'",(key,)).fetchone())

    def test_batch_codes_create_append_duplicates_rollback_and_delete_keeps_history(self):
        self.login()
        spec={'title':'批量兑换码奖品','cost':20,'kind':'code','codes':['FIRST-01','FIRST-02']}
        response=self.admin.post('/api/admin/members/prizes',headers=self.ah,json=spec)
        self.assertEqual(response.status_code,200,response.text)
        key=response.json()['id'];spec['codes']=['FIRST-03']
        self.assertEqual(self.admin.put('/api/admin/members/prizes/'+key,headers=self.ah,json=spec).status_code,200)
        self.assertEqual(self.client.get('/api/member/catalog').json()['prizes'][0]['stock'],3)
        self.assertNotIn('FIRST-',json.dumps(self.client.get('/api/member/catalog').json()))
        order=self.redeem(key).json()
        spec['codes']=['NEW-01','FIRST-01'];spec['title']='不应保存'
        self.assertEqual(self.admin.put('/api/admin/members/prizes/'+key,headers=self.ah,json=spec).status_code,409)
        self.assertEqual(self.client.get('/api/member/catalog').json()['prizes'][0]['title'],'批量兑换码奖品')
        self.assertEqual(self.client.delete('/api/admin/members/prizes/'+key).status_code,401)
        self.assertEqual(self.admin.delete('/api/admin/members/prizes/'+key).status_code,403)
        self.assertEqual(self.admin.delete('/api/admin/members/prizes/'+key,headers=self.ah).status_code,200)
        self.assertEqual(self.client.get('/api/member/catalog').json()['prizes'],[])
        self.assertEqual(self.redeem(key).status_code,404)
        self.assertEqual(self.client.get('/api/member/center').json()['redemptions'][0]['delivery'],order['delivery'])
        self.assertEqual(self.admin.get('/api/admin/members').json()['counts']['redemptions'],1)
        self.assertEqual(self.admin.put('/api/admin/members/prizes/'+key,headers=self.ah,json=spec).status_code,404)

    def test_test_reward_needs_server_observed_response_owner_and_daily_cap(self):
        self.login()
        def proxy(kind,raw,observer=None):
            body=json.dumps({'choices':[{'message':{'content':'A'}}]}).encode()
            observe_success(observer,200,body)
            return Response(body,media_type='application/json')
        for index in range(4):
            start=self.member_post('tests/start',{'task_id':'task_'+str(index)+'_long','kind':'ability'})
            self.assertEqual(start.status_code,200,start.text)
            ticket=start.json()['id']
            self.assertEqual(self.member_post('tests/'+ticket+'/complete').status_code,409)
            with patch('backend.proxy.forward_browser',side_effect=proxy):
                for _ in range(3):
                    response=self.client.post('/api/chat',headers={'X-Member-Test':ticket},json={'baseUrl':'https://example.com/v1','apiKey':'sk-private-no-storage','payload':{'model':'x'}})
                    self.assertEqual(response.status_code,200,response.text)
            with ThreadPoolExecutor(max_workers=3) as pool:
                responses=list(pool.map(lambda _:self.member_post('tests/'+ticket+'/complete'),range(3)))
            self.assertTrue(all(r.status_code==200 for r in responses))
            self.assertEqual(sum(r.json()['points'] for r in responses),5 if index<3 else 0)
        center=self.client.get('/api/member/center').json()
        self.assertEqual(center['member']['balance'],115)
        self.assertEqual(center['progress']['test'],3)
        self.assertNotIn('sk-private-no-storage',self.db.path.read_bytes().decode('latin1'))
        other=TestClient(self.app,base_url='http://127.0.0.1')
        try:
            self.login('other@example.com',other)
            self.assertEqual(self.member_post('tests/'+ticket+'/complete',client=other).status_code,404)
        finally:other.close()

    def test_observer_does_not_accept_error_empty_or_incomplete_stream(self):
        observed=[]
        callback=lambda:observed.append(True)
        for status,body in [(500,b'{"choices":[{"message":{"content":"A"}}]}'),(200,b'{"error":"bad"}'),(200,b'{}'),(200,b'data: {"choices":[{"delta":{"content":"A"},"finish_reason":null}]}\n\n')]:
            observe_success(callback,status,body)
        self.assertEqual(observed,[])
        observe_success(callback,200,b'data: {"choices":[{"delta":{"content":"A"}}]}\n\ndata: [DONE]\n\n')
        self.assertEqual(observed,[True])
        observe_success(callback,200,b'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"A"}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n')
        self.assertEqual(len(observed),2)
        observe_success(callback,200,b'{"content":[{"type":"text","text":""}]}')
        self.assertEqual(len(observed),2)

    def test_stream_observer_requires_normal_end_and_records_before_end_is_forwarded(self):
        async def collect(ending):
            events=queue.Queue();observed=[];output=[]
            for event in [{'type':'status','status':200},
                          {'type':'chunk','text':'{"choices":[{"message":{"content":"A"}}]}'},
                          {'type':ending, 'message':'fixture error'}]:events.put(event)
            stream=SimpleNamespace(start=lambda:None,started=time.monotonic(),queue=events,close=lambda:None)
            async for chunk in live_events(stream,lambda:observed.append(True)):
                output.append(chunk)
                if b'"type": "end"' in chunk:self.assertEqual(observed,[True])
            return observed
        self.assertEqual(asyncio.run(collect('end')),[True])
        self.assertEqual(asyncio.run(collect('error')),[])

    def test_generic_ad_events_do_not_award_points(self):
        self.login()
        for n in range(4):
            self.db.save('ads','ad-'+str(n),{'title':'赞助商 '+str(n),'name':'广告','placement':'hero','enabled':True,'link':'https://example.com','booking_status':'published','starts_at':None,'ends_at':None})
        ads=self.client.get('/api/public/bootstrap?content_only=true',headers={'Referer':'http://127.0.0.1/points.html'}).json()['ads']
        self.assertTrue(all(a.get('tracking_token') for a in ads))
        def click(ad,**kw):
            return self.client.post('/api/public/advertising/events',headers={'Origin':'http://127.0.0.1','User-Agent':'Mozilla/5.0 Chrome/130.0'},json={'events':[{'token':ad['tracking_token'],'kind':'click','view_id':secrets.token_hex(16),'page':'/points.html',**kw}]})
        self.assertEqual(click(ads[0],automated=True).status_code,200)
        self.assertEqual(self.client.get('/api/member/center').json()['member']['balance'],100)
        for ad in ads:
            self.assertEqual(click(ad).status_code,200)
            self.assertEqual(click(ad).status_code,200)
        center=self.client.get('/api/member/center').json()
        self.assertEqual((center['member']['balance'],center['progress']['ad']),(100,0))

    def test_admin_search_pagination_and_user_filters(self):
        member=self.login()['member']['id']
        self.member_post('checkin')
        report=self.admin.get('/api/admin/members?section=ledger&page_size=1&page=1').json()
        self.assertEqual(report['counts']['ledger'],2)
        self.assertEqual(len(report['ledger']),1)
        page2=self.admin.get('/api/admin/members?section=ledger&page_size=1&page=2').json()
        self.assertNotEqual(report['ledger'][0]['id'],page2['ledger'][0]['id'])
        self.assertEqual(self.admin.get('/api/admin/members?section=members&q=nonexistent').json()['counts']['members'],0)
        self.assertEqual(self.admin.get('/api/admin/members?section=ledger&member_id='+member).json()['counts']['ledger'],2)
        self.assertEqual(self.admin.get('/api/admin/members?section=ledger&member_id=not-owner').json()['counts']['ledger'],0)

    def test_point_code_shared_between_two_members_only_credits_one(self):
        self.login()
        issue = '/api/admin/members/point-codes'
        self.assertEqual(self.client.post(issue, json={'points': 17}).status_code, 401)
        self.assertEqual(self.admin.post(issue, headers=self.ah, json={'points': 17, 'count': 501}).status_code, 422)
        code = self.admin.post(issue, headers=self.ah, json={'points': 17}).json()['codes'][0]
        with TestClient(self.app, base_url='http://127.0.0.1') as other:
            self.login('second@example.com', other)
            with ThreadPoolExecutor(max_workers=2) as pool:
                results = list(pool.map(lambda client: self.member_post('points/redeem', {'code': code.lower()}, client),
                                        [self.client, other]))
            self.assertEqual(sorted(r.status_code for r in results), [200, 409])
            balances = [client.get('/api/member/center').json()['member']['balance'] for client in [self.client, other]]
            self.assertEqual(sorted(balances), [100, 117])
        with self.db.connect() as con:
            self.assertEqual(con.execute("SELECT COUNT(*) FROM member_ledger WHERE event_key LIKE 'point-code:%'").fetchone()[0], 1)

    def test_point_code_admin_management_and_batch_copy(self):
        self.login()
        path = '/api/admin/members/point-codes'
        create = self.admin.post(path, headers=self.ah, json={'points': 25, 'count': 4, 'prefix': 'FORUM'}).json()
        codes = create['codes']
        self.admin.post(path, headers=self.ah, json={'points': 50})
        listing = self.admin.get(path, params={'batch_id': create['batch_id']}).json()
        self.assertEqual(listing['total'], 4)
        self.assertNotIn(codes[0], json.dumps(listing))
        ids = [row['id'] for row in listing['items']]
        actions = path + '/actions'
        batch = path + '/batches/' + create['batch_id'] + '/copy'
        def act(action, keys):
            return self.admin.post(actions, headers=self.ah, json={'action': action, 'ids': keys})
        self.assertEqual(self.client.get(path).status_code, 401)
        self.assertEqual(self.client.post(batch, json={}).status_code, 401)
        self.assertEqual(self.admin.post(actions, json={'action':'view','ids':ids[:1]}).status_code, 403)
        self.assertEqual(act('view', ids[:1]).json()['codes'], codes[:1])
        self.assertEqual(act('disable', ids[:2]).status_code, 200)
        self.assertEqual(self.member_post('points/redeem', {'code': codes[0]}).status_code, 404)
        self.assertEqual(act('copy', ids).status_code, 409)
        self.assertEqual(act('enable', ids[1:2]).status_code, 200)
        self.assertEqual(self.member_post('points/redeem', {'code': codes[1]}).status_code, 200)
        self.assertEqual(act('delete', ids[1:]).status_code, 409)
        self.assertEqual(act('disable', ids[1:]).status_code, 409)
        self.assertEqual(act('enable', ids[:2]).status_code, 409)
        self.assertEqual(self.admin.post(batch, headers=self.ah, json={}).json()['codes'], codes[2:])
        self.assertEqual(act('copy', ids[2:][::-1]).json()['codes'], codes[2:][::-1])
        record = self.admin.get(path, params={'status':'used', 'q':'person@example.com'}).json()
        self.assertEqual(record['total'], 1)
        self.assertTrue(record['items'][0]['used_at'])
        self.assertEqual(record['items'][0]['member_email'], 'person@example.com')
        second = self.admin.get(path, params={'q':'forum', 'page_size':2, 'page':2}).json()
        self.assertEqual(second['counts'], {'all':4, 'unused':2, 'used':1, 'disabled':1})
        self.assertEqual([row['id'] for row in second['items']], ids[2:])
        self.assertEqual(act('delete', [ids[0], ids[2]]).status_code, 200)
        self.assertEqual(act('view', ids[:1]).status_code, 409)
        self.assertEqual(self.member_post('points/redeem', {'code': codes[2]}).status_code, 404)
        self.assertEqual(self.client.get('/api/member/center').json()['member']['balance'], 125)
        with self.db.connect() as con:
            log = str([tuple(row) for row in con.execute('SELECT action,target FROM audit')])
            self.assertFalse(any(code in log for code in codes))

    def test_existing_point_codes_survive_upgrade_and_restart(self):
        from backend.members import install
        self.login()
        path = '/api/admin/members/point-codes'
        codes = self.admin.post(path, headers=self.ah, json={'points':9,'count':2}).json()['codes']
        self.member_post('points/redeem', {'code':codes[0]})
        with self.db.connect(write=True) as con:
            con.executescript('''
                ALTER TABLE member_point_codes RENAME TO before_upgrade;
                CREATE TABLE member_point_codes AS SELECT id,code_hash,cipher,points,created,used_by,used_at FROM before_upgrade;
                DROP TABLE before_upgrade;
            ''')
        install(self.db)
        batch = self.admin.get(path).json()['batches'][0]['batch_id']
        install(self.db)
        self.assertEqual(self.admin.post(path+'/batches/'+batch+'/copy',headers=self.ah,json={}).json()['codes'], codes[1:])
        self.assertEqual(self.member_post('points/redeem', {'code':codes[0]}).status_code, 409)
        self.assertEqual(self.member_post('points/redeem', {'code':codes[1]}).status_code, 200)

    def test_point_codes_are_generated_once_and_redeemed_once(self):
        self.login()
        response = self.admin.post('/api/admin/members/point-codes', headers=self.ah,
                                   json={'points': 250, 'count': 2, 'prefix': 'forum'})
        self.assertEqual(response.status_code, 200, response.text)
        payload = response.json()
        self.assertEqual(payload['count'], 2)
        self.assertTrue(all(code.startswith('FORUM-') for code in payload['codes']))
        self.assertNotIn(payload['codes'][0], self.db.path.read_bytes().decode('latin1'))
        first = self.member_post('points/redeem', {'code': payload['codes'][0]})
        self.assertEqual(first.status_code, 200, first.text)
        self.assertEqual(first.json()['points'], 250)
        self.assertEqual(self.client.get('/api/member/center').json()['member']['balance'], 350)
        self.assertEqual(self.member_post('points/redeem', {'code': payload['codes'][0]}).status_code, 409)
        self.assertEqual(self.member_post('points/redeem', {'code': 'MT-NOT-REAL'}).status_code, 404)
        listing = self.admin.get('/api/admin/members/point-codes', headers=self.ah).json()
        self.assertEqual(listing['total'], 2)
        self.assertTrue(any(item['used'] for item in listing['items']))
