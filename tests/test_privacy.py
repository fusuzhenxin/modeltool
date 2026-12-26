import tempfile
import unittest

from fastapi.testclient import TestClient

from backend.app import create_app

ORIGIN = 'http://127.0.0.1'


class PrivacyTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.app = create_app(self.temp.name)
        self.db = self.app.state.db
        self.client = TestClient(self.app, base_url=ORIGIN)
        self.db.save('ads', 'privacy-ad', {'title': '测试广告', 'name': '测试广告', 'placement': 'hero', 'enabled': True,
            'link': 'https://example.com', 'booking_status': 'published', 'starts_at': None, 'ends_at': None})
        self.db.save('stations', 'privacy-station', {'name': '测试站', 'domain': 'privacy.example', 'visible': True, 'models': []})

    def tearDown(self):
        self.client.close()
        self.temp.cleanup()

    def ads(self):
        return self.client.get('/api/public/bootstrap?content_only=true', headers={'Referer': ORIGIN + '/index.html'})

    def test_normal_statistics_issue_tickets_without_banner_choice(self):
        for choice in ('', 'necessary-v1', 'optional-v0'):
            self.client.cookies.set('modeltool_privacy', choice)
            response = self.ads()
            self.assertEqual(response.status_code, 200)
            self.assertIn('tracking_token', response.json()['ads'][0])
            self.assertIn('modeltool_ad_visitor', self.client.cookies)
            tokens = self.client.post('/api/public/station-traffic/session', json={'page': 'daily', 'station_ids': ['privacy-station']},
                headers={'Origin': ORIGIN, 'Referer': ORIGIN + '/relays.html'})
            self.assertIn('privacy-station', tokens.json()['tokens'])
            self.assertIn('modeltool_station_visitor', self.client.cookies)

    def test_normal_visits_are_recorded_without_an_opt_in_cookie(self):
        response = self.ads()
        self.assertIn('modeltool_ad_visitor', response.headers['set-cookie'])
        ad = response.json()['ads'][0]
        event = {'token': ad['tracking_token'], 'view_id': 'privacy-view-12345678', 'page': '/index.html', 'kind': 'impression'}
        self.assertEqual(self.client.post('/api/public/advertising/events', json={'events': [event]}, headers={'Origin': ORIGIN}).json()['accepted'], 1)
        self.client.cookies.set('modeltool_privacy', 'necessary-v1')
        event['view_id'] = 'privacy-view-87654321'
        self.assertEqual(self.client.post('/api/public/advertising/events', json={'events': [event]}, headers={'Origin': ORIGIN}).json()['accepted'], 1)
        with self.db.connect() as con:
            self.assertEqual(con.execute('SELECT COUNT(*) FROM ad_traffic').fetchone()[0], 2)

    def test_policy_is_readable_without_javascript_and_matches_actual_statistics(self):
        response = self.client.get('/privacy.html')
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers['cache-control'], 'no-store')
        for text in ('2201219073@qq.com', '保存期限', '个人 API', '第三方', '删除', '30 分钟', '10 分钟'):
            self.assertIn(text, response.text)
        self.assertNotIn('src="https://www.googletagmanager.com', response.text)
        self.assertIn('页面正常加载 Google Tag Manager', response.text)
        self.assertNotIn('默认关闭', response.text)
        self.assertNotIn('修改统计选择', response.text)


if __name__ == '__main__':
    unittest.main()
