import copy
import unittest
from unittest.mock import patch
from fastapi import FastAPI
from fastapi.testclient import TestClient
from backend import network_diagnostics as network


class NetworkDiagnosticTests(unittest.TestCase):
    def setUp(self):
        network._cache.clear()
        network._rates.clear()
        network._cooldown.clear()
        app=FastAPI()
        network.register(app)
        self.client=TestClient(app)
        self.raw={'ip':'1.1.1.1','location':{'country_code':'US','city':'Test','timezone':'America/Los_Angeles'},'asn':{'asn':123,'org':'Example ISP','type':'isp'},'company':{'name':'Example','type':'isp'},'is_datacenter':False,'is_proxy':False,'is_vpn':False,'is_tor':False,'is_abuser':False}

    def tearDown(self):
        self.client.close()

    def test_private_reserved_multicast_and_urls_rejected_before_request(self):
        with patch.object(network,'fetch_json') as sender:
            for value in ['127.0.0.1','10.0.0.1','169.254.169.254','::1','fc00::1','224.0.0.1','::ffff:127.0.0.1','https://example.com','8.8.8.8@evil.test','1.1.1.1/path']:
                self.assertEqual(self.client.get('/api/network/lookup',params={'ip':value}).status_code,422,value)
            sender.assert_not_called()

    def test_real_labels_are_normalized_cached_and_returned_as_copies(self):
        with patch.object(network,'fetch_json',return_value=self.raw) as sender:
            first=network.lookup('1.1.1.1')
            self.assertFalse(first['network']['intel']['isProxy'])
            first['network']['intel']['isProxy']=True
            self.assertFalse(network.lookup('1.1.1.1')['network']['intel']['isProxy'])
            self.assertEqual(sender.call_count,1)
            self.assertEqual(sender.call_args.args[0],'https://api.ipapi.is/?q=1.1.1.1')

    def test_fallback_keeps_risk_tags_unknown_and_heuristics_explicit(self):
        fallback={'ip':'1.1.1.1','success':True,'country_code':'US','city':'Test','connection':{'org':'Example Cloud LLC','asn':123},'timezone':{'id':'America/Los_Angeles'}}
        with patch.object(network,'fetch_json',side_effect=[ValueError('unavailable'),fallback]):
            result=self.client.get('/api/network/lookup',params={'ip':'1.1.1.1'}).json()
        self.assertEqual(result['source'],'ipwho.is')
        self.assertIsNone(result['network']['intel']['isDatacenter'])
        self.assertEqual(result['network']['heuristicType'],'datacenter')
        self.assertTrue(result['warnings'])

    def test_masked_terminal_response_and_unavailable_provider(self):
        with patch.object(network,'fetch_json',return_value=copy.deepcopy(self.raw)):
            response=self.client.get('/api/network/inspect',params={'ip':'1.1.1.1','format':'text','mask':'1'})
        self.assertEqual(response.status_code,200)
        self.assertNotIn('1.1.1.1',response.text)
        self.assertIn('1.1.***.***',response.text)
        self.assertIn('Perspective: supplied-ip',response.text)
        network._cache.clear()
        with patch.object(network,'fetch_json',side_effect=ValueError('unavailable')):
            self.assertEqual(self.client.get('/api/network/lookup',params={'ip':'8.8.8.8'}).status_code,503)

    def test_anonymous_lookup_is_rate_limited(self):
        with patch.object(network,'fetch_json',return_value=self.raw):
            for _ in range(45):
                self.assertEqual(self.client.get('/api/network/lookup',params={'ip':'1.1.1.1'}).status_code,200)
            self.assertEqual(self.client.get('/api/network/lookup',params={'ip':'1.1.1.1'}).status_code,429)
