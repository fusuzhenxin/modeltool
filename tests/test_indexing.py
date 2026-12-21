import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import urllib.error

from backend.core import Database, ROOT
from backend.indexing import IndexNow, KEY, KEY_PATH, ORIGIN, submit
from backend.public_pages import public_inventory


class IndexingTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.db = Database(self.temp.name)
        self.db.save('stations', 'public', {'name':'public', 'domain':'public.example', 'visible':True})
        self.db.save('stations', 'hidden', {'name':'hidden', 'domain':'hidden.example', 'visible':False})
        self.report('public-report', 'public', 'published')
        self.report('private-draft', 'public', 'draft')
        self.report('hidden-report', 'hidden', 'published')
        self.now = 1000
        self.batches = []

    def tearDown(self):
        self.temp.cleanup()

    def report(self, ident, site, status):
        self.db.save('reports', ident, {'station_id':site,'status':status,'created':1000,
            'result':{'model':'test','kind':'site_candy','time':'2026-12-03 10:00','raw':'private-secret','sections':[]}})

    def sender(self, urls):
        self.batches.append(urls)
        return 200, 0

    def test_initial_submission_is_public_only_and_survives_restart_without_duplicates(self):
        service = IndexNow(self.db, self.sender, lambda:self.now)
        result = service.sync()
        self.assertEqual(result['status'], 200)
        self.assertIn(ORIGIN + '/relays.html?id=public-report', self.batches[0])
        self.assertIn(ORIGIN + '/relays.html?date=2026-12-03', self.batches[0])
        for private in ('private-draft','hidden-report','hidden.example','private-secret','/api/','/admin/'):
            self.assertNotIn(private, json.dumps(self.batches))
        again = IndexNow(self.db, self.sender, lambda:self.now)
        self.assertEqual(again.sync()['submitted'], 0)
        self.assertEqual(len(self.batches), 1)

    def test_new_publication_and_removal_are_submitted_without_private_drafts(self):
        service = IndexNow(self.db, self.sender, lambda:self.now)
        service.sync()
        self.report('new-report', 'public', 'published')
        service.sync()
        self.assertIn(ORIGIN + '/relays.html?id=new-report', self.batches[-1])
        self.assertNotIn(ORIGIN + '/relays.html?id=public-report', self.batches[-1])
        self.report('new-report', 'public', 'draft')
        service.sync()
        self.assertIn(ORIGIN + '/relays.html?id=new-report', self.batches[-1])
        self.assertEqual(service.state()['urls'][ORIGIN + '/relays.html?id=new-report'], 'removed')
        service.sync()
        self.assertEqual(len(self.batches), 3)

    def test_failures_back_off_without_losing_pending_urls(self):
        responses = iter([(429, 900), (200, 0)])
        def sender(urls):
            self.batches.append(urls)
            return next(responses)
        service = IndexNow(self.db, sender, lambda:self.now)
        self.assertEqual(service.sync()['submitted'], 0)
        self.assertEqual(service.state()['urls'], {})
        self.now += 899
        self.assertEqual(service.sync()['submitted'], 0)
        self.assertEqual(len(self.batches), 1)
        self.now += 1
        self.assertEqual(service.sync()['status'], 200)
        self.assertEqual(self.batches[0], self.batches[1])

    def test_large_inventory_is_split_at_protocol_limit(self):
        inventory = [{'loc':ORIGIN + '/relays.html?id=' + str(i),'revision':'v1'} for i in range(10003)]
        service = IndexNow(self.db, self.sender, lambda:self.now)
        with patch('backend.indexing.public_inventory', return_value=inventory):
            self.assertEqual(service.sync()['submitted'], 10000)
            self.assertEqual(service.sync()['submitted'], 3)
            self.assertEqual(service.sync()['submitted'], 0)
        self.assertEqual(len(set(self.batches[0]) & set(self.batches[1])), 0)

    def test_indexnow_payload_uses_public_verification_file_and_handles_pending_validation(self):
        class Accepted:
            status = 202
            def __enter__(self): return self
            def __exit__(self, *args): return False
        with patch('backend.indexing.urllib.request.urlopen', return_value=Accepted()) as send:
            url = ORIGIN + '/relays.html?id=published'
            self.assertEqual(submit([url]), (202, 0))
            request = send.call_args.args[0]
            data = json.loads(request.data)
            self.assertEqual(data, {'host':'www.modeltool.cn','key':KEY,'keyLocation':ORIGIN+KEY_PATH,'urlList':[url]})
        with self.assertRaises(ValueError):
            submit(['https://other.example/private'])
        with self.assertRaises(ValueError):
            submit([ORIGIN + '/api/admin/reports'])

    def test_static_inventory_discovers_new_canonicals_and_excludes_noindex_and_foreign_urls(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            for filename, url, robots in [('new.html',ORIGIN+'/new.html','index,follow'),('private.html',ORIGIN+'/private.html','noindex'),('foreign.html','https://other.example/page','index')]:
                (root/filename).write_text('<meta name="robots" content="'+robots+'"><link rel="canonical" href="'+url+'">')
            entries = public_inventory(self.db, (ROOT/'sitemap.xml').read_text(), root)
            urls = {entry['loc'] for entry in entries}
            self.assertIn(ORIGIN+'/new.html', urls)
            self.assertNotIn(ORIGIN+'/private.html', urls)
            self.assertNotIn('https://other.example/page', urls)
