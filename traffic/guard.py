"""Per-IP sliding-window guard for a single website, with time-limited bans."""
import collections
import concurrent.futures
import datetime as dt
import sqlite3
import time

import report

WINDOW = 3.0
MAX_REQUESTS = 10
LONG_WINDOW = 60.0
LONG_MAX_REQUESTS = 25
BAN_SECONDS = 15 * 60
MAX_TRACKED = 20000
VERIFY_PENDING_MAX = 64


class Guard:
    def __init__(self, path, clock=time.time, verifier=report.verify.__wrapped__):
        self.db = sqlite3.connect(path, timeout=0.2)
        self.db.execute('PRAGMA journal_mode=WAL')
        self.db.executescript('''
          CREATE TABLE IF NOT EXISTS blocks(ip TEXT PRIMARY KEY, started REAL NOT NULL, expires REAL NOT NULL, window REAL NOT NULL DEFAULT 3);
        ''')
        if 'window' not in {row[1] for row in self.db.execute('PRAGMA table_info(blocks)')}:
            self.db.execute('ALTER TABLE blocks ADD COLUMN window REAL NOT NULL DEFAULT 3')
        self.db.commit()
        self.clock = clock
        self.verifier = verifier
        self.windows = collections.OrderedDict()
        self.seen = collections.OrderedDict()
        self.checks = collections.OrderedDict()
        self.pool = concurrent.futures.ThreadPoolExecutor(max_workers=4)

    def verified(self, ip, agent):
        lower = agent.lower()
        provider = 'google' if 'googlebot' in lower else ('yandex' if 'yandex' in lower else None)
        if not provider:
            return False
        key = (ip, provider)
        cached = self.checks.get(key)
        if cached is not None and cached[0].done():
            try:
                ttl = 3600 if cached[0].result() is True else 60
            except Exception:
                ttl = 60
            if self.clock() - cached[1] >= ttl:
                del self.checks[key]
                cached = None
        future = cached[0] if cached else None
        if future is None:
            # Never enqueue an unbounded number of expensive DNS lookups.
            if sum(not f.done() for f, _ in self.checks.values()) >= VERIFY_PENDING_MAX:
                return False
            future = self.pool.submit(self.verifier, ip, provider)
            self.checks[key] = (future, self.clock())
            if len(self.checks) > MAX_TRACKED:
                self.checks.popitem(last=False)
        else:
            self.checks.move_to_end(key)
        if not future.done():
            return False
        try:
            return future.result() is True
        except Exception:
            return False

    def check(self, ip, agent, request_id=''):
        if not ip:
            return False
        now = self.clock()
        key = (ip, request_id) if request_id else None
        if key and key in self.seen:
            seen_at, previous = self.seen[key]
            if now - seen_at < 30:
                self.seen.move_to_end(key)
                return previous
        def result(blocked):
            if key:
                self.seen[key] = (now, blocked)
                self.seen.move_to_end(key)
                if len(self.seen) > MAX_TRACKED * 2:
                    self.seen.popitem(last=False)
            return blocked
        # An actually verified search robot must not stay blocked.
        if self.verified(ip, agent):
            if self.db.execute('SELECT 1 FROM blocks WHERE ip=?', (ip,)).fetchone():
                self.db.execute('DELETE FROM blocks WHERE ip=?', (ip,))
                self.db.commit()
            self.windows.pop(ip, None)
            return result(False)
        row = self.db.execute('SELECT expires FROM blocks WHERE ip=?', (ip,)).fetchone()
        if row and row[0] > now:
            return result(True)
        window = self.windows.pop(ip, collections.deque())
        while window and window[0] <= now - LONG_WINDOW:
            window.popleft()
        window.append(now)
        self.windows[ip] = window
        if len(self.windows) > MAX_TRACKED:
            self.windows.popitem(last=False)
        short_count = sum(t > now - WINDOW for t in window)
        trigger_window = WINDOW if short_count > MAX_REQUESTS else (LONG_WINDOW if len(window) > LONG_MAX_REQUESTS else 0)
        if not trigger_window:
            return result(False)
        self.db.execute('INSERT INTO blocks(ip,started,expires,window) VALUES(?,?,?,?) ON CONFLICT(ip) DO UPDATE SET started=excluded.started, expires=excluded.expires, window=excluded.window', (ip, now, now + BAN_SECONDS, trigger_window))
        # Reclassify the requests in the triggering window, including those before the ban.
        cutoff = dt.datetime.fromtimestamp(now - trigger_window, dt.timezone.utc).isoformat()
        self.db.execute('UPDATE events SET is_bot=1 WHERE ip=? AND at>=?', (ip, cutoff))
        self.db.commit()
        self.windows.pop(ip, None)
        return result(True)

    def unblock(self, ip):
        self.db.execute('DELETE FROM blocks WHERE ip=?', (ip,))
        self.db.commit()
        self.windows.pop(ip, None)

    def list_blocks(self):
        now = self.clock()
        self.db.execute('DELETE FROM blocks WHERE expires < ?', (now - 30 * 86400,))
        self.db.commit()
        rows = self.db.execute('SELECT ip,started,expires,window FROM blocks ORDER BY started DESC LIMIT 200').fetchall()
        def iso(t): return dt.datetime.fromtimestamp(t, dt.timezone.utc).isoformat()
        return [{'ip': ip, 'started': iso(started), 'expires': iso(expires), 'window': window, 'active': expires > now} for ip, started, expires, window in rows]
