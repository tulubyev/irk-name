import datetime as dt
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import collector

class Geo:
    def __init__(self, value): self.value = value
    def get(self, ip): return self.value

class CollectorTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.db = collector.init_db(Path(self.temp.name) / 'data.sqlite')
        self.secret = b'x' * 32
        self.date = dt.datetime(2026, 12, 26, tzinfo=dt.timezone.utc)
    def tearDown(self):
        self.db.close()
        self.temp.cleanup()
    def test_only_last_forwarded_address_is_used(self):
        self.assertEqual(collector.client_ip('192.0.2.1, 2001:db8::1'), '2001:db8::1')
        self.assertIsNone(collector.client_ip('192.0.2.1, invalid'))
    def test_daily_counts_and_pseudonymisation(self):
        city = Geo({'country': {'iso_code': 'RU'}, 'city': {'names': {'ru': 'Иркутск'}}})
        asn = Geo({'autonomous_system_organization': 'test net'})
        with patch.object(collector.report, 'category', return_value='прочие запросы'):
            collector.record(self.db, self.secret, city, asn, '8.8.8.8', 'secret-agent', 'person-one', self.date)
            collector.record(self.db, self.secret, city, asn, '8.8.8.8', 'secret-agent', 'person-one', self.date)
            collector.record(self.db, self.secret, city, asn, '8.8.8.8', 'secret-agent', 'person-one', self.date - dt.timedelta(days=1))
        out = collector.summary(self.db, today=self.date.date())
        self.assertEqual(out['requests'], 3)
        self.assertEqual(out['persons']['person-one'], 3)
        self.assertEqual([x['count'] for x in out['daily_unique_ips']], [1, 1])
        self.assertNotIn('8.8.8.8', repr(out))
        self.assertNotIn('secret-agent', repr(out))
        self.assertNotIn('8.8.8.8', repr(list(self.db.iterdump())))
        self.assertNotIn('secret-agent', repr(list(self.db.iterdump())))
    def test_old_rows_are_removed(self):
        with patch.object(collector.report, 'category', return_value='прочие запросы'):
            collector.record(self.db, self.secret, None, None, '8.8.8.8', '-', '', self.date - dt.timedelta(days=31))
            collector.record(self.db, self.secret, None, None, '1.1.1.1', '-', '', self.date)
        self.assertEqual(self.db.execute('select count(*) from unique_ips').fetchone()[0], 1)
        self.assertEqual(collector.summary(self.db, today=self.date.date())['requests'], 1)
    def test_invalid_slug_and_address_not_saved(self):
        collector.record(self.db, self.secret, None, None, 'invalid', '-', '<script>', self.date)
        out = collector.summary(self.db, today=self.date.date())
        self.assertEqual(out['persons'], {})
        self.assertEqual(out['daily_unique_ips'], [])
        self.assertEqual(out['categories']['нет адреса для проверки'], 1)

if __name__ == '__main__': unittest.main()
