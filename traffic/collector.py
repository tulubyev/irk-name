"""Per-project traffic collector; stores aggregates and per-day pseudonyms, never IPs."""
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
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from urllib.parse import urlsplit

import maxminddb
import report

RETENTION_DAYS = 30
DATA = Path(os.environ.get('TRAFFIC_DATA_DIR', '/data'))
GEOIP = Path(os.environ.get('GEOIP_DIR', '/geoip'))
QUEUE = queue.Queue(maxsize=5000)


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
    ''')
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


def record(db, secret, citydb, asndb, forwarded, agent, person, now=None):
    now = now or dt.datetime.now(dt.timezone.utc)
    day = now.date().isoformat()
    ip = client_ip(forwarded)
    with db:
        increment(db, day, 'total', 'requests')
        if ip:
            token = hmac.new(secret, (day + ':' + ip).encode(), hashlib.sha256).digest()
            db.execute('INSERT OR IGNORE INTO unique_ips VALUES(?,?)', (day, token))
            category = report.category(ip, agent)
            city = citydb.get(ip) if citydb else None
            asn = asndb.get(ip) if asndb else None
            country = (city or {}).get('country', {}).get('iso_code', 'не определена')
            names = (city or {}).get('city', {}).get('names', {})
            town = names.get('ru') or names.get('en') or 'не определён'
            network = (asn or {}).get('autonomous_system_organization', 'не определена')
            for kind, label in [('country', country), ('city', town), ('network', network)]:
                increment(db, day, kind, label[:200])
        else:
            category = 'нет адреса для проверки'
        increment(db, day, 'category', category)
        if person and re.fullmatch(r'[a-z0-9-]{1,120}', person):
            increment(db, day, 'person', person)
        cutoff = (now.date() - dt.timedelta(days=RETENTION_DAYS - 1)).isoformat()
        db.execute('DELETE FROM counts WHERE day < ?', (cutoff,))
        db.execute('DELETE FROM unique_ips WHERE day < ?', (cutoff,))


def summary(db, days=30, today=None):
    today = today or dt.datetime.now(dt.timezone.utc).date()
    days = max(1, min(RETENTION_DAYS, days))
    since = (today - dt.timedelta(days=days - 1)).isoformat()
    counts = collections.defaultdict(dict)
    for kind, label, n in db.execute('SELECT kind,label,SUM(n) FROM counts WHERE day>=? GROUP BY kind,label ORDER BY SUM(n) DESC LIMIT 1000', (since,)):
        counts[kind][label] = n
    daily = db.execute('SELECT day,COUNT(*) FROM unique_ips WHERE day>=? GROUP BY day ORDER BY day DESC', (since,)).fetchall()
    return {'days': days, 'since': since, 'requests': counts['total'].get('requests', 0), 'categories': counts['category'], 'countries': counts['country'], 'cities': counts['city'], 'networks': counts['network'], 'persons': counts['person'], 'daily_unique_ips': [{'day': d, 'count': n} for d, n in daily], 'retention_days': RETENTION_DAYS}


def open_geoip(name):
    try:
        return maxminddb.open_database(str(GEOIP / f'GeoLite2-{name}.mmdb'))
    except (OSError, ValueError):
        return None


def worker(path, secret):
    db = init_db(path)
    citydb, asndb = open_geoip('City'), open_geoip('ASN')
    while True:
        item = QUEUE.get()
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
        if urlsplit(self.path).path != '/collect':
            self.send_error(404)
            return
        forwarded = self.headers.get('X-Traffic-Forwarded-For', '')[:1024]
        agent = self.headers.get('X-Traffic-Agent', '')[:1024]
        person = self.headers.get('X-Traffic-Person', '')[:120]
        try:
            QUEUE.put_nowait((forwarded, agent, person, dt.datetime.now(dt.timezone.utc)))
        except queue.Full:
            self.send_response(503)
        else:
            self.send_response(204)
        self.end_headers()

    def do_GET(self):
        if self.path == '/healthz':
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b'ok')
            return
        if self.path != '/summary':
            self.send_error(404)
            return
        try:
            db = sqlite3.connect(DATA / 'traffic.sqlite', timeout=2)
            payload = json.dumps(summary(db), ensure_ascii=False).encode()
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
    DATA.mkdir(parents=True, exist_ok=True)
    secret = load_secret(DATA)
    db = init_db(DATA / 'traffic.sqlite')
    db.close()
    threading.Thread(target=worker, args=(DATA / 'traffic.sqlite', secret), daemon=True).start()
    HTTPServer(('0.0.0.0', 8089), Handler).serve_forever()


if __name__ == '__main__':
    main()
