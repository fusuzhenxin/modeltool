import json
import secrets
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch

from fastapi.testclient import TestClient
from backend.core import now
from tests import test_members as fixtures

ORIGIN='http://127.0.0.1'
BROWSER='Mozilla/5.0 Chrome/130.0 Safari/537.36'


class AdVisitTests(unittest.TestCase):
    tearDown=fixtures.MemberTests.tearDown
    challenge=fixtures.MemberTests.challenge
    login=fixtures.MemberTests.login

    def setUp(self):
        fixtures.MemberTests.setUp(self)
        self.db.save('member_settings','rules',{'welcome_points':100,'ad_points':5})
        self.client.headers['User-Agent']=BROWSER

        self.auth=self.login()
        self.headers={'Origin':ORIGIN,'X-Member-CSRF':self.auth['csrf']}
        self.ids=[]
        for index in range(4):
            key='visit-ad-'+str(index);self.ids.append(key)
            self.db.save('ads',key,{'title':'赞助商 '+str(index),'name':'广告','placement':'hero','enabled':True,'link':'https://example.com','booking_status':'published','starts_at':None,'ends_at':None})

    def tickets(self,page='/points.html',client=None):
        return (client or self.client).get('/api/public/bootstrap?content_only=true',headers={'Referer':ORIGIN+page}).json()['ads']

    def start(self,ad=None,**extra):
        ad=ad or self.tickets()[0]
        return self.client.post('/api/member/ad-visits/start',headers=self.headers,json={'token':ad['tracking_token'],'view_id':secrets.token_hex(16),**extra})

    def test_reward_service_and_normal_ads_work_without_banner_choice(self):
        self.client.cookies.set('modeltool_privacy', 'necessary-v1')
        record = self.tickets('/points.html')[0]
        self.assertIn('tracking_token', record)
        self.assertEqual(self.start(record).status_code, 200)
        self.assertIn('tracking_token', self.tickets('/index.html')[0])

    def leave(self,key,client=None,headers=None):
        return (client or self.client).post('/api/member/ad-visits/'+key+'/leave',headers=headers or self.headers,json={})

    def returned(self,key,client=None,headers=None):
        return (client or self.client).post('/api/member/ad-visits/'+key+'/return',headers=headers or self.headers,json={})

    def test_no_click_or_leave_only_or_fast_return_awards_points(self):
        key=self.start().json()['id']
        self.assertEqual(self.client.get('/api/member/center').json()['member']['balance'],100)
        self.assertEqual(self.returned(key).status_code,409)
        self.assertEqual(self.leave(key).status_code,200)
        early=self.returned(key)
        self.assertEqual(early.status_code,200,early.text)
        self.assertFalse(early.json()['qualified'])
        with patch('backend.members.now',return_value=now()+10):
            self.assertEqual(self.returned(key).json()['points'],0)
        self.assertEqual(self.client.get('/api/member/center').json()['member']['balance'],100)

    def test_qualified_return_is_atomic_replay_safe_and_one_per_ad(self):
        key=self.start().json()['id'];self.leave(key)
        with patch('backend.members.now',return_value=now()+3.1):
            with ThreadPoolExecutor(max_workers=5) as pool:
                responses=list(pool.map(lambda _:self.returned(key),range(5)))
        self.assertTrue(all(r.status_code==200 for r in responses))
        self.assertEqual(sum(r.json()['points'] for r in responses),5)
        self.assertFalse(self.start().json()['eligible'])
        center=self.client.get('/api/member/center').json()
        self.assertEqual((center['member']['balance'],center['progress']['ad']),(105,1))

    def test_daily_three_awards_across_parallel_different_ads(self):
        keys=[self.start(ad).json()['id'] for ad in self.tickets()]
        for key in keys:self.leave(key)
        with patch('backend.members.now',return_value=now()+3.1):
            with ThreadPoolExecutor(max_workers=4) as pool:
                responses=list(pool.map(self.returned,keys))
        self.assertTrue(all(r.status_code==200 for r in responses))
        self.assertEqual(sum(r.json()['points'] for r in responses),15)
        self.assertEqual(self.client.get('/api/member/center').json()['progress']['ad'],3)

    def test_invalid_page_ticket_forged_ticket_csrf_and_other_account_cannot_claim(self):
        self.assertEqual(self.start(self.tickets('/index.html')[0]).status_code,403)
        ad=self.tickets()[0]
        self.assertEqual(self.client.post('/api/member/ad-visits/start',json={'token':ad['tracking_token'],'view_id':secrets.token_hex(16)}).status_code,403)
        self.assertEqual(self.start(ad|{'tracking_token':'f'*80}).status_code,403)
        key=self.start(ad).json()['id'];self.leave(key)
        other=TestClient(self.app,base_url=ORIGIN)
        try:
            auth=self.login('other-visit@example.com',other)
            self.assertEqual(self.returned(key,other,{'X-Member-CSRF':auth['csrf']}).status_code,409)
        finally:other.close()

    def test_expired_disabled_and_replaced_visits_are_not_rewarded(self):
        ad=self.tickets()[0];old=self.start(ad).json()['id'];new=self.start(ad).json()['id']
        self.assertNotEqual(old,new)
        self.assertEqual(self.returned(old).status_code,409)
        self.leave(new)
        saved=self.db.get('ads',ad['id']);self.db.save('ads',ad['id'],saved|{'enabled':False})
        with patch('backend.members.now',return_value=now()+3.1):
            self.assertEqual(self.returned(new).status_code,409)
        self.assertEqual(self.client.get('/api/member/center').json()['member']['balance'],100)
        key=self.start(self.tickets()[0]).json()['id']
        with self.db.connect(write=True) as con:con.execute('UPDATE member_ad_visits SET expires=0 WHERE id=?',(key,))
        self.assertEqual(self.leave(key).status_code,409)

    def test_automated_or_admin_visits_record_statistics_without_rewards(self):
        self.assertFalse(self.start(automated=True).json()['eligible'])
        self.client.cookies.update(self.admin.cookies)
        self.assertFalse(self.start().json()['eligible'])
        self.assertEqual(self.client.get('/api/member/center').json()['member']['balance'],100)

    def test_sources_are_server_derived_and_visible_only_to_admin_including_exports(self):
        for page in ('/index.html','/points.html'):
            ad=self.tickets(page)[0]
            response=self.client.post('/api/public/advertising/events',headers={'Origin':ORIGIN},json={'events':[{'token':ad['tracking_token'],'view_id':secrets.token_hex(16),'kind':'click','page':page}]})
            self.assertEqual(response.status_code,200,response.text)
        report=self.admin.get('/api/admin/advertising/analytics').json()
        self.assertEqual(report['click_sources'],{'task_clicks':1,'ordinary_clicks':1})
        self.assertEqual(report['summary']['clicks'],2)
        self.assertEqual(sum(r['task_clicks'] for r in report['details']),1)
        self.assertEqual(sum(r['ordinary_clicks'] for r in report['details']),1)
        account=self.admin.post('/api/admin/sponsors',headers=self.ah,json={'username':'visit-owner','display_name':'站长','password':'fixture-owner-password','enabled':True,'ad_ids':self.ids})
        self.assertEqual(account.status_code,200,account.text)
        owner=TestClient(self.app,base_url=ORIGIN)
        try:
            self.assertEqual(owner.post('/api/sponsor/login',json={'username':'visit-owner','password':'fixture-owner-password'}).status_code,200)
            report=owner.get('/api/sponsor/analytics')
            self.assertEqual(report.status_code,200,report.text)
            self.assertEqual(report.json()['summary']['clicks'],2)
            for term in ('click_sources','task_clicks','ordinary_clicks'):
                self.assertNotIn(term,report.text)
            csv=owner.get('/api/sponsor/report.csv').text
            self.assertNotIn('任务点击',csv)
            self.assertNotIn('普通点击',csv)
        finally:owner.close()
