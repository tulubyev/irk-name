import importlib.util
import pathlib
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('report', pathlib.Path(__file__).with_name('report.py'))
report = importlib.util.module_from_spec(spec)
spec.loader.exec_module(report)

class ReportTest(unittest.TestCase):
    def test_only_irk_router_is_included(self):
        line = '8.8.8.8 - - [25/Dec/2026:12:00:00 +0000] "GET / HTTP/2.0" 200 22 "-" "Googlebot/2.1" 17 "irkname@docker" "http://172.28.0.4:80" 2ms'
        self.assertEqual(report.parse(line), ('8.8.8.8', 200, 'Googlebot/2.1'))
        self.assertIsNone(report.parse(line.replace('irkname@docker', 'other@docker')))
        self.assertIsNone(report.parse(line.replace('8.8.8.8', 'invalid')))
    def test_searchbot_needs_forward_confirmation(self):
        with patch.object(report.socket, 'gethostbyaddr', return_value=('crawl.googlebot.com', [], [])), patch.object(report.socket, 'getaddrinfo', return_value=[(2, 1, 6, '', ('8.8.8.8', 0))]):
            report.verify.cache_clear()
            self.assertEqual(report.category('8.8.8.8', 'Googlebot/2.1'), 'Google: подтверждён')
        with patch.object(report.socket, 'gethostbyaddr', return_value=('crawl.googlebot.com.evil.example', [], [])):
            report.verify.cache_clear()
            self.assertEqual(report.category('8.8.8.8', 'Googlebot/2.1'), 'Google: не подтверждён')
    def test_failed_dns_is_not_verified(self):
        with patch.object(report.socket, 'gethostbyaddr', side_effect=OSError('dns')):
            report.verify.cache_clear()
            self.assertEqual(report.category('8.8.8.8', 'YandexBot'), 'Яндекс: не подтверждён')
    def test_unknown_user_agent_is_not_human(self):
        self.assertEqual(report.category('8.8.8.8', '-'), 'нет User-Agent')

if __name__ == '__main__':
    unittest.main()
