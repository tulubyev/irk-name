"""Per-project traffic collector with limited-retention request details."""
import calendar
import collections
import datetime as dt
import hashlib
import hmac
import ipaddress
import json
import os
import queue
import re
import secrets
import sqlite3
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import maxminddb
import report
import guard

RETENTION_DAYS = 30
DETAIL_DAYS = 7
MAX_EVENTS_PER_DAY = 50000
MAX_PERSON_LABELS_PER_DAY = 5000
DATA = Path(os.environ.get('TRAFFIC_DATA_DIR', '/data'))
GEOIP = Path(os.environ.get('GEOIP_DIR', '/geoip'))
QUEUE = queue.Queue(maxsize=5000)
GUARD = None


def client_ip(forwarded):
    # Last hop from Traefik is the TCP peer; do not trust a client-supplied first hop.
    try:
        return str(ipaddress.ip_address(forwarded.split(',')[-1].strip()))
    except ValueError:
        return None


def init_db(path):
    db = sqlite3.connect(path, timeout=5)
    db.execute('PRAGMA journal_mode=WAL')
    db.executescript('''
      CREATE TABLE IF NOT EXISTS counts(day TEXT NOT NULL, kind TEXT NOT NULL, label TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY(day,kind,label));
      CREATE TABLE IF NOT EXISTS unique_ips(day TEXT NOT NULL, token BLOB NOT NULL, PRIMARY KEY(day,token));
      CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY, day TEXT NOT NULL, at TEXT NOT NULL, ip TEXT NOT NULL, url TEXT NOT NULL, referer TEXT NOT NULL, agent TEXT NOT NULL, category TEXT NOT NULL, country TEXT NOT NULL, network TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS events_day ON events(day);
      CREATE INDEX IF NOT EXISTS events_at ON events(at);
      CREATE INDEX IF NOT EXISTS events_ip_at ON events(ip, at);
      CREATE TABLE IF NOT EXISTS blocks(ip TEXT PRIMARY KEY, started REAL NOT NULL, expires REAL NOT NULL, window REAL NOT NULL DEFAULT 3);

    ''')
    if 'is_bot' not in {row[1] for row in db.execute('PRAGMA table_info(events)')}:
        db.execute('ALTER TABLE events ADD COLUMN is_bot INTEGER NOT NULL DEFAULT 0')
    db.commit()
    return db


def load_secret(directory):
    path = directory / 'visitor-key'
    try:
        fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    except FileExistsError:
        value = path.read_bytes()
    else:
        value = secrets.token_bytes(32)
        with os.fdopen(fd, 'wb') as f:
            f.write(value)
    if len(value) != 32:
        raise ValueError('Некорректный ключ статистики')
    return value


def increment(db, day, kind, label):
    db.execute('INSERT INTO counts VALUES(?,?,?,1) ON CONFLICT(day,kind,label) DO UPDATE SET n=n+1', (day, kind, label))


def increment_person(db, day, person):
    existing = db.execute("SELECT 1 FROM counts WHERE day=? AND kind='person' AND label=?", (day, person)).fetchone()
    if existing:
        increment(db, day, 'person', person)
        return
    slots = db.execute("SELECT n FROM counts WHERE day=? AND kind='person_slots' AND label='tracked'", (day,)).fetchone()
    if slots is None:
        count = db.execute("SELECT COUNT(*) FROM counts WHERE day=? AND kind='person'", (day,)).fetchone()[0]
        db.execute("INSERT INTO counts VALUES(?,'person_slots','tracked',?)", (day, count))
    else:
        count = slots[0]
    if count >= MAX_PERSON_LABELS_PER_DAY:
        increment(db, day, 'person_overflow', 'other')
        return
    increment(db, day, 'person', person)
    increment(db, day, 'person_slots', 'tracked')


def record(db, secret, citydb, asndb, forwarded, agent, person, url='', referer='', now=None, blocked=False):
    now = now or dt.datetime.now(dt.timezone.utc)
    day = now.date().isoformat()
    ip = client_ip(forwarded)
    country, network, town = 'не определена', 'не определена', 'не определён'
    category = report.category(ip, agent) if ip else 'нет адреса для проверки'
    city = citydb.get(ip) if ip and citydb else None
    asn = asndb.get(ip) if ip and asndb else None
    if ip:
        country = (city or {}).get('country', {}).get('iso_code', 'не определена')
        names = (city or {}).get('city', {}).get('names', {})
        town = names.get('ru') or names.get('en') or 'не определён'
        network = (asn or {}).get('autonomous_system_organization', 'не определена')
    with db:
        increment(db, day, 'total', 'requests')
        if ip:
            token = hmac.new(secret, (day + ':' + ip).encode(), hashlib.sha256).digest()
            db.execute('INSERT OR IGNORE INTO unique_ips VALUES(?,?)', (day, token))
            for kind, label in [('country', country), ('city', town), ('network', network)]:
                increment(db, day, kind, label[:200])
        increment(db, day, 'category', category)
        row = db.execute("SELECT n FROM counts WHERE day=? AND kind='detail_count' AND label='events'", (day,)).fetchone()
        if (row[0] if row else 0) < MAX_EVENTS_PER_DAY:
            increment(db, day, 'detail_count', 'events')
            ban = db.execute('SELECT started,expires,window FROM blocks WHERE ip=?', (ip,)).fetchone() if ip else None
            is_bot = blocked or bool(ban and ban[0] - ban[2] <= now.timestamp() <= ban[1])
            db.execute('INSERT INTO events(day,at,ip,url,referer,agent,category,country,network,is_bot) VALUES(?,?,?,?,?,?,?,?,?,?)',
                (day, now.isoformat(), ip or '', url[:8192], referer[:8192], agent[:1024], category, country, network, int(is_bot)))
        if person and re.fullmatch(r'[a-z0-9-]{1,120}', person):
            increment_person(db, day, person)
        prune(db, now)


def prune(db, now):
    cutoff = (now.date() - dt.timedelta(days=RETENTION_DAYS - 1)).isoformat()
    event_cutoff = (now - dt.timedelta(days=DETAIL_DAYS)).isoformat()
    with db:
        # Keep non-identifying daily aggregates; detail counters remain short-lived.
        db.execute("DELETE FROM counts WHERE kind='detail_count' AND day < ?", (cutoff,))
        db.execute('DELETE FROM unique_ips WHERE day < ?', (cutoff,))
        db.execute('DELETE FROM events WHERE at < ?', (event_cutoff,))
        db.execute('DELETE FROM blocks WHERE expires < ?', (now.timestamp() - RETENTION_DAYS * 86400,))


def period_start(today, period):
    if period == 'all':
        return '0001-01-01'
    if period == '30d':
        return (today - dt.timedelta(days=29)).isoformat()
    months = {'3m': 3, '6m': 6, '12m': 12}[period]
    month_index = today.year * 12 + today.month - 1 - months
    year, month = divmod(month_index, 12)
    month += 1
    return dt.date(year, month, min(today.day, calendar.monthrange(year, month)[1])).isoformat()


def summary(db, days=30, today=None, page=1, bot_page=1, search_page=1, period='30d'):
    today = today or dt.datetime.now(dt.timezone.utc).date()
    period = period if period in ('30d', '3m', '6m', '12m', 'all') else '30d'
    since = period_start(today, period)
    first_day = db.execute("SELECT MIN(day) FROM counts WHERE kind='total'").fetchone()[0]
    range_start = first_day if period == 'all' else since
    days = max(0, (today - dt.date.fromisoformat(range_start)).days + 1) if range_start else 0
    counts = collections.defaultdict(dict)
    for kind in ('total', 'category', 'country', 'city', 'network', 'person'):
        for label, n in db.execute('SELECT label,SUM(n) FROM counts WHERE day>=? AND kind=? GROUP BY label ORDER BY SUM(n) DESC LIMIT 1000', (since, kind)):
            counts[kind][label] = n
    daily = db.execute('SELECT day,COUNT(*) FROM unique_ips WHERE day>=? GROUP BY day ORDER BY day DESC', (since,)).fetchall()
    page = max(1, min(3500, page))
    bot_page = max(1, min(3500, bot_page))
    search_page = max(1, min(3500, search_page))
    ordinary = "is_bot=0 AND category NOT IN ('Google: подтверждён', 'Яндекс: подтверждён', 'Google: не подтверждён', 'Яндекс: не подтверждён', 'другие автоматические клиенты (по User-Agent)')"
    suspicious = "is_bot=1 OR (is_bot=0 AND category IN ('Google: не подтверждён', 'Яндекс: не подтверждён', 'другие автоматические клиенты (по User-Agent)'))"
    verified = "is_bot=0 AND category IN ('Google: подтверждён', 'Яндекс: подтверждён')"
    event_total = db.execute('SELECT COUNT(*) FROM events WHERE ' + ordinary).fetchone()[0]
    bot_total = db.execute('SELECT COUNT(*) FROM events WHERE ' + suspicious).fetchone()[0]
    events = db.execute('SELECT at,ip,url,referer,agent,category,country,network FROM events WHERE ' + ordinary + ' ORDER BY id DESC LIMIT 100 OFFSET ?', ((page - 1) * 100,)).fetchall()
    search_events = db.execute('SELECT at,ip,url,referer,agent,category,country,network FROM events WHERE ' + verified + ' ORDER BY id DESC LIMIT 100 OFFSET ?', ((search_page - 1) * 100,)).fetchall()
    search_total = db.execute('SELECT COUNT(*) FROM events WHERE ' + verified).fetchone()[0]
    normal_countries = dict(db.execute('SELECT country,COUNT(*) FROM events WHERE ' + ordinary + ' GROUP BY country ORDER BY COUNT(*) DESC LIMIT 100'))
    normal_networks = dict(db.execute('SELECT network,COUNT(*) FROM events WHERE ' + ordinary + ' GROUP BY network ORDER BY COUNT(*) DESC LIMIT 100'))
    normal_daily = [{'day': d, 'count': n} for d, n in db.execute("SELECT day,COUNT(DISTINCT ip) FROM events WHERE " + ordinary + " AND ip != '' GROUP BY day ORDER BY day DESC")]
    bot_events = db.execute('SELECT at,ip,url,referer,agent,category,country,network FROM events WHERE ' + suspicious + ' ORDER BY id DESC LIMIT 100 OFFSET ?', ((bot_page - 1) * 100,)).fetchall()
    event_keys = ('at', 'ip', 'url', 'referer', 'agent', 'category', 'country', 'network')
    return {'period': period, 'first_day': first_day, 'events': [dict(zip(event_keys, event)) for event in events], 'bot_events': [dict(zip(event_keys, event)) for event in bot_events], 'bot_total': bot_total, 'bot_page': bot_page, 'search_page': search_page, 'search_events': [dict(zip(event_keys, event)) for event in search_events], 'search_total': search_total, 'normal_countries': normal_countries, 'normal_networks': normal_networks, 'normal_daily': normal_daily, 'blocks': GUARD.list_blocks() if GUARD else [], 'event_total': event_total, 'event_page': page, 'detail_days': DETAIL_DAYS, 'detail_limit': MAX_EVENTS_PER_DAY, 'days': days, 'since': since, 'requests': counts['total'].get('requests', 0), 'categories': counts['category'], 'countries': counts['country'], 'cities': counts['city'], 'networks': counts['network'], 'persons': counts['person'], 'daily_unique_ips': [{'day': d, 'count': n} for d, n in daily], 'retention_days': RETENTION_DAYS}


def open_geoip(name):
    try:
        return maxminddb.open_database(str(GEOIP / f'GeoLite2-{name}.mmdb'))
    except (OSError, ValueError):
        return None


def refresh_dns_cache(last, now):
    if now - last >= 60:
        report.verify.cache_clear()
        return now
    return last


def worker(path, secret):
    db = init_db(path)
    citydb, asndb = open_geoip('City'), open_geoip('ASN')
    last_dns_refresh = time.monotonic()
    while True:
        last_dns_refresh = refresh_dns_cache(last_dns_refresh, time.monotonic())
        try:
            item = QUEUE.get(timeout=60)
        except queue.Empty:
            try:
                prune(db, dt.datetime.now(dt.timezone.utc))
            except sqlite3.Error:
                print('traffic: не удалось очистить записи', flush=True)
            continue
        try:
            record(db, secret, citydb, asndb, *item)
        except Exception:
            # Never log client data; collection errors must not affect the site.
            print('traffic: не удалось обработать запись', flush=True)
        finally:
            QUEUE.task_done()


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_POST(self):
        path = urlsplit(self.path).path
        if path == '/unblock':
            try:
                length = int(self.headers.get('Content-Length', '0'))
                if length < 1 or length > 1024:
                    raise ValueError('invalid length')
                ip = str(ipaddress.ip_address(json.loads(self.rfile.read(length)).get('ip', '')))
                GUARD.unblock(ip)
            except (ValueError, TypeError, AttributeError, UnicodeDecodeError, json.JSONDecodeError):
                self.send_error(400)
                return
            self.send_response(204)
            self.end_headers()
            return
        if path != '/collect':
            self.send_error(404)
            return
        forwarded = self.headers.get('X-Traffic-Forwarded-For', '')[:1024]
        agent = self.headers.get('X-Traffic-Agent', '')[:1024]
        person = self.headers.get('X-Traffic-Person', '')[:120]
        url = self.headers.get('X-Traffic-Url', '')[:8192]
        referer = self.headers.get('X-Traffic-Referer', '')[:8192]
        try:
            QUEUE.put_nowait((forwarded, agent, person, url, referer, dt.datetime.now(dt.timezone.utc)))
        except queue.Full:
            self.send_response(503)
        else:
            self.send_response(204)
        self.end_headers()

    def do_GET(self):
        if self.path == '/guard':
            forwarded = self.headers.get('X-Traffic-Forwarded-For', '')[:1024]
            ip = client_ip(forwarded)
            agent = self.headers.get('X-Traffic-Agent', '')[:1024]
            request_id = self.headers.get('X-Traffic-Request-Id', '')
            request_id = request_id if re.fullmatch(r'[a-f0-9]{32}', request_id) else ''
            blocked = GUARD.check(ip, agent, request_id)
            if blocked:
                try:
                    QUEUE.put_nowait((forwarded, agent, self.headers.get('X-Traffic-Person', '')[:120], self.headers.get('X-Traffic-Url', '')[:8192], self.headers.get('X-Traffic-Referer', '')[:8192], dt.datetime.now(dt.timezone.utc), True))
                except queue.Full:
                    pass
            self.send_response(403 if blocked else 204)
            self.end_headers()
            return
        if self.path == '/healthz':
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b'ok')
            return
        parts = urlsplit(self.path)
        if parts.path != '/summary':
            self.send_error(404)
            return
        try:
            params = parse_qs(parts.query)
            def read_page(name):
                raw = params.get(name, ['1'])[0]
                return int(raw) if raw.isascii() and raw.isdigit() and len(raw) <= 4 else 1
            db = sqlite3.connect(DATA / 'traffic.sqlite', timeout=2)
            period = params.get('period', ['30d'])[0]
            payload = json.dumps(summary(db, page=read_page('page'), bot_page=read_page('bot_page'), search_page=read_page('search_page'), period=period), ensure_ascii=False).encode()
            db.close()
        except sqlite3.Error:
            self.send_error(503)
            return
        self.send_response(200)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Length', str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)


def main():
    os.umask(0o077)
    DATA.mkdir(parents=True, exist_ok=True)
    secret = load_secret(DATA)
    db = init_db(DATA / 'traffic.sqlite')
    db.close()
    os.chmod(DATA / 'traffic.sqlite', 0o600)
    global GUARD
    GUARD = guard.Guard(DATA / 'traffic.sqlite')
    threading.Thread(target=worker, args=(DATA / 'traffic.sqlite', secret), daemon=True).start()
    HTTPServer(('0.0.0.0', 8089), Handler).serve_forever()


if __name__ == '__main__':
    main()
