import datetime as dt
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

import collector
import guard

class Clock:
    def __init__(self): self.t = 1798243200.0
    def __call__(self): return self.t

class GuardTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.path = Path(self.tmp.name) / 'traffic.sqlite'
        self.db = collector.init_db(self.path)
        self.clock = Clock()
        self.guard = guard.Guard(self.path, clock=self.clock, verifier=lambda ip, provider: False)
    def tearDown(self):
        self.guard.pool.shutdown(wait=True)
        self.guard.db.close()
        self.db.close()
        self.tmp.cleanup()
    def test_limit_blocks_eleventh_and_expires(self):
        for i in range(10):
            self.clock.t += .1
            self.assertFalse(self.guard.check('8.8.8.8', 'client'))
        self.assertTrue(self.guard.check('8.8.8.8', 'client'))
        self.assertTrue(self.guard.check('8.8.8.8', 'client'))
        self.assertTrue(self.guard.list_blocks()[0]['active'])
        self.clock.t += guard.BAN_SECONDS + 1
        self.assertFalse(self.guard.check('8.8.8.8', 'client'))
    def test_slow_scanner_blocks_after_25_in_a_minute(self):
        ip = '93.123.109.165'
        with patch.object(collector.report, 'category', return_value='прочие запросы'):
            for i in range(25):
                now = dt.datetime.fromtimestamp(self.clock.t, dt.timezone.utc)
                self.assertFalse(self.guard.check(ip, 'client'))
                collector.record(self.db, b'x'*32, None, None, ip, 'client', '', now=now)
                self.clock.t += 2
        self.assertTrue(self.guard.check(ip, 'client'))
        block = self.guard.list_blocks()[0]
        self.assertEqual(block['window'], 60)
        result = collector.summary(self.db, today=dt.datetime.fromtimestamp(self.clock.t, dt.timezone.utc).date())
        self.assertEqual(result['bot_total'], 25)
        self.assertEqual(result['event_total'], 0)

    def test_minute_window_expires_without_a_ban(self):
        for _ in range(25):
            self.assertFalse(self.guard.check('8.8.8.8', 'client'))
            self.clock.t += 3
        self.assertFalse(self.guard.check('8.8.8.8', 'client'))
        self.assertEqual(self.guard.list_blocks(), [])

    def test_three_second_window_and_unblock(self):
        for i in range(10): self.assertFalse(self.guard.check('8.8.8.8', 'client'))
        self.clock.t += 3
        self.assertFalse(self.guard.check('8.8.8.8', 'client'))
        for i in range(9): self.assertFalse(self.guard.check('8.8.8.8', 'client'))
        self.assertTrue(self.guard.check('8.8.8.8', 'client'))
        self.guard.unblock('8.8.8.8')
        self.assertFalse(self.guard.check('8.8.8.8', 'client'))
    def test_ban_is_persistent_and_flags_recent_events(self):
        with patch.object(collector.report, 'category', return_value='прочие запросы'):
            for i in range(10):
                now = dt.datetime.fromtimestamp(self.clock.t, dt.timezone.utc)
                self.assertFalse(self.guard.check('8.8.8.8', 'client'))
                collector.record(self.db, b'x'*32, None, None, '8.8.8.8', 'client', '', now=now)
                self.clock.t += .1
        self.assertTrue(self.guard.check('8.8.8.8', 'client'))
        out = collector.summary(self.db, today=dt.datetime.fromtimestamp(self.clock.t, dt.timezone.utc).date())
        self.assertEqual(out['event_total'], 0)
        self.assertEqual(out['bot_total'], 10)
        other = guard.Guard(self.path, clock=self.clock, verifier=lambda ip, provider: False)
        try: self.assertTrue(other.check('8.8.8.8', 'client'))
        finally: other.pool.shutdown(wait=True); other.db.close()
    def test_denied_requests_are_separate_from_other_requests(self):
        now = dt.datetime.fromtimestamp(self.clock.t, dt.timezone.utc)
        with patch.object(collector.report, 'category', return_value='прочие запросы'):
            collector.record(self.db, b'x'*32, None, None, '8.8.8.8', 'client', '', now=now)
            collector.record(self.db, b'x'*32, None, None, '1.1.1.1', 'scanner', '', now=now, blocked=True)
        data = collector.summary(self.db, today=now.date())
        self.assertEqual(data['event_total'], 1)
        self.assertEqual(data['bot_total'], 1)
        self.assertEqual(data['events'][0]['ip'], '8.8.8.8')
        self.assertEqual(data['bot_events'][0]['ip'], '1.1.1.1')

    def test_known_robots_and_search_are_separated_from_other_clients(self):
        now = dt.datetime.fromtimestamp(self.clock.t, dt.timezone.utc)
        labels = ['прочие запросы', 'другие автоматические клиенты (по User-Agent)', 'Google: подтверждён']
        with patch.object(collector.report, 'category', side_effect=labels):
            for i in range(3):
                collector.record(self.db, b'x'*32, None, None, f'192.0.2.{i+1}', 'client', '', now=now)
        result = collector.summary(self.db, today=now.date())
        self.assertEqual((result['event_total'], result['bot_total'], result['search_total']), (1, 1, 1))
        self.assertEqual(result['normal_daily'][0]['count'], 1)

    def test_scanner_and_search_tables_paginate(self):
        now = dt.datetime.fromtimestamp(self.clock.t, dt.timezone.utc)
        with patch.object(collector.report, 'category', return_value='прочие запросы'):
            for i in range(101):
                collector.record(self.db, b'x'*32, None, None, '8.8.8.8', 'client', '', now=now, blocked=True)
        with patch.object(collector.report, 'category', return_value='Google: подтверждён'):
            for i in range(101):
                collector.record(self.db, b'x'*32, None, None, '1.1.1.1', 'Googlebot', '', now=now)
        result = collector.summary(self.db, today=now.date(), bot_page=2, search_page=2)
        self.assertEqual((result['bot_total'], len(result['bot_events']), result['bot_page']), (101, 1, 2))
        self.assertEqual((result['search_total'], len(result['search_events']), result['search_page']), (101, 1, 2))

    def test_confirmed_crawler_exempt_but_spoof_is_not(self):
        self.guard.verifier = lambda ip, provider: ip == '8.8.8.8'
        self.guard.verified('8.8.8.8', 'Googlebot/2.1')
        self.guard.verified('1.1.1.1', 'Googlebot/2.1')
        for future, _ in self.guard.checks.values(): future.result(timeout=3)
        for _ in range(30): self.assertFalse(self.guard.check('8.8.8.8', 'Googlebot/2.1'))
        for _ in range(10): self.assertFalse(self.guard.check('1.1.1.1', 'Googlebot/2.1'))
        self.assertTrue(self.guard.check('1.1.1.1', 'Googlebot/2.1'))
    def test_failed_dns_is_rechecked_and_verified_crawler_is_unblocked(self):
        ip = '8.8.8.8'
        self.assertFalse(self.guard.verified(ip, 'Googlebot/2.1'))
        for future, _ in self.guard.checks.values(): future.result(timeout=3)
        for _ in range(11): self.guard.check(ip, 'Googlebot/2.1')
        self.assertTrue(self.guard.list_blocks()[0]['active'])
        self.clock.t += 61
        self.guard.verifier = lambda ip, provider: True
        self.guard.verified(ip, 'Googlebot/2.1')
        for future, _ in self.guard.checks.values(): future.result(timeout=3)
        self.assertFalse(self.guard.check(ip, 'Googlebot/2.1'))
        self.assertEqual(self.guard.list_blocks(), [])

    def test_internal_redirects_do_not_increase_rate(self):
        for _ in range(25):
            self.assertFalse(self.guard.check('8.8.8.8', 'client', 'same-request'))
        for i in range(9):
            self.assertFalse(self.guard.check('8.8.8.8', 'client', str(i)))
        self.assertTrue(self.guard.check('8.8.8.8', 'client', 'eleventh'))

    def test_missing_address_never_blocks(self):
        for _ in range(30): self.assertFalse(self.guard.check(None, 'client'))

if __name__ == '__main__': unittest.main()
