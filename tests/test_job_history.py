import json
import unittest
from datetime import datetime
from unittest.mock import patch

from backend.core import TZ
from tests import test_job_exclusions as fixtures
from tests.test_stability import AT


class JobHistoryTests(unittest.TestCase):
    setUp = fixtures.JobExclusionTests.setUp
    tearDown = fixtures.JobExclusionTests.tearDown
    site = fixtures.JobExclusionTests.site
    job = fixtures.JobExclusionTests.job
    action = fixtures.JobExclusionTests.action

    def history(self, **params):
        response = self.client.get('/api/admin/job-history', params=params)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    @patch('backend.stability.now', return_value=AT)
    def test_filter_finds_old_failure_beyond_recent_300_and_exclude_updates_public_tags(self, _clock):
        self.job()
        failed = self.job(status='failed', error='接口返回 HTTP 502', started=AT-86400)
        with self.db.connect(write=True) as con:
            con.executemany("""INSERT INTO jobs(id,station_id,model,config,status,created,started,ended)
                VALUES(?, 'a','other','{"kind":"site_candy"}','done',?,?,?)""",
                [(f'new-{i}', AT+i, AT+i, AT+i+1) for i in range(305)])
        self.assertNotIn(failed['id'], {row['id'] for row in self.client.get('/api/admin/jobs').json()})
        data = self.history(station_id='a', model='m', kind='site_relay', status='failed', exclusion='included')
        self.assertEqual(data['total'], 1)
        self.assertEqual(data['items'][0]['id'], failed['id'])
        self.assertEqual(data['items'][0]['stat_outcome'], 'upstream')
        before = self.client.get('/api/public/stability', params={'model':'m'}).json()['stations'][0]
        self.assertEqual(before['diagnostic_types']['http_502'], 1)
        self.assertEqual(self.action(failed).json()['count'], 1)
        self.assertEqual(self.history(model='m', status='failed', exclusion='included')['total'], 0)
        excluded = self.history(model='m', exclusion='excluded')['items'][0]
        self.assertTrue(excluded['exclusion']['active'])
        self.assertEqual((excluded['error'], excluded['status'], excluded['stat_outcome']), ('接口返回 HTTP 502','failed','manual'))
        after = self.client.get('/api/public/stability', params={'model':'m'}).json()['stations'][0]
        self.assertEqual((after['failed'], after['failure_types'], after['excluded']['manual']), (0, {}, 1))
        self.assertNotIn('http_502', after['diagnostic_types'])
        self.assertEqual(self.action(failed,'restore').json()['count'], 1)
        restored = self.client.get('/api/public/stability', params={'model':'m'}).json()['stations'][0]
        self.assertEqual(restored['diagnostic_types']['http_502'], 1)

    def test_children_are_individual_samples_with_exact_model_and_project_filters(self):
        self.site('b')
        first = self.job(status='failed',error='接口返回 HTTP 500',cfg={'kind':'site_relay','execution_id':'group','execution_index':0,'credential':'must-not-leak'})
        self.job(status='failed',error='接口返回 HTTP 502',model='m-other',cfg={'kind':'site_relay','execution_id':'group','execution_index':1})
        self.job(status='failed',error='接口返回 HTTP 502',cfg={'kind':'site_trace','execution_id':'group','execution_index':2})
        self.job('b',status='failed',error='接口返回 HTTP 500')
        result = self.history(station_id='a',model='m',kind='site_relay',status='failed')
        self.assertEqual((result['total'],result['items'][0]['id'],result['items'][0]['execution_id']),(1,first['id'],'group'))
        self.assertNotIn('must-not-leak',json.dumps(result))
        self.assertEqual(self.action(first).json()['count'],1)
        self.assertEqual(self.history(exclusion='excluded')['total'],1)

    def test_paginate_before_loading_reports_and_date_uses_beijing_started_time(self):
        start = datetime(2026,11,15,0,0,tzinfo=TZ).timestamp()
        end = datetime(2026,11,16,0,0,tzinfo=TZ).timestamp()
        self.job(started=start-1)
        selected = [self.job(started=at,created=start-86400)['id'] for at in (start, start+1,end-0.001)]
        self.job(started=end)
        params={'start':'2026-11-15','end':'2026-11-15','page_size':2}
        first = self.history(**params)
        second = self.history(**params,page=2)
        self.assertEqual((first['total'], first['pages'], len(first['items']),len(second['items'])),(3,2,2,1))
        self.assertEqual([r['id'] for r in first['items']+second['items']],list(reversed(selected)))
        self.assertEqual(self.history(**params,page=999)['page'],2)
        self.assertEqual(self.history(q=selected[0])['total'],1)
        self.assertEqual(self.history(q='%')['total'],0)

    def test_auth_validation_and_empty_history(self):
        for params in ({'page':0},{'page_size':201},{'exclusion':'anything'},{'status':'partial'},
                       {'start':'2026-11-16','end':'2026-11-15'},{'end':'9999-12-31'}, {'start':'invalid'}):
            self.assertEqual(self.client.get('/api/admin/job-history',params=params).status_code,422)
        self.assertEqual(self.history(page_size=200)['total'],0)
        self.client.cookies.clear()
        self.assertEqual(self.client.get('/api/admin/job-history').status_code,401)


if __name__ == '__main__':
    unittest.main()
