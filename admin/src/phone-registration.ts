import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { mkdirSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { normalizeRussianPhone, sendSmsCode } from './sms-ru';
import { LEGAL_DATE } from '../../src/lib/operator';

const CODE_TTL = 5 * 60_000;
const SESSION_TTL = 7 * 86400_000;
const WINDOW = 86400_000;
type Sender = (phone: string, code: string, ip: string) => Promise<void>;

/** Серверная регистрация: номер подтверждается только реальным одноразовым кодом. */
export class PhoneRegistration {
  private db: DatabaseSync;
  constructor(dir: string, private secret: string, private send: Sender, private now = () => Date.now()) {
    if (Buffer.byteLength(secret) < 32) throw new Error('registration secret is too short');
    mkdirSync(dir, { recursive: true, mode: 0o700 }); chmodSync(dir, 0o700);
    this.db = new DatabaseSync(join(dir, 'registration.sqlite'));
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS attempts (phone_tag TEXT NOT NULL, ip_tag TEXT NOT NULL, created INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS attempts_time ON attempts(created);
      CREATE TABLE IF NOT EXISTS challenges (id TEXT PRIMARY KEY, phone TEXT NOT NULL, code_hash TEXT NOT NULL, expires INTEGER NOT NULL, consent_policy TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, phone TEXT NOT NULL UNIQUE, created INTEGER NOT NULL, consent_policy TEXT NOT NULL, consent_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires INTEGER NOT NULL);`);
  }
  close() { this.db.close(); }
  cleanup() {
    const now = this.now();
    this.db.prepare('DELETE FROM attempts WHERE created < ?').run(now - WINDOW);
    this.db.prepare('DELETE FROM challenges WHERE expires < ?').run(now);
    this.db.prepare('DELETE FROM sessions WHERE expires < ?').run(now);
  }
  private tag(v: string) { return createHmac('sha256', this.secret).update(v).digest('hex'); }
  private tokenHash(v: string) { return createHash('sha256').update(v).digest('hex'); }
  async request(phoneInput: string, ip: string): Promise<string> {
    const phone = normalizeRussianPhone(phoneInput);
    if (!phone) throw new Error('invalid');
    const now = this.now(), phoneTag = this.tag(`phone:${phone}`), ipTag = this.tag(`ip:${ip}`);
    const id = randomBytes(24).toString('base64url');
    const code = String(randomInt(100000, 1000000));
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('DELETE FROM attempts WHERE created < ?').run(now - WINDOW);
      this.db.prepare('DELETE FROM challenges WHERE expires < ?').run(now);
      this.db.prepare('DELETE FROM sessions WHERE expires < ?').run(now);
      const count = (sql: string, ...args: (string | number)[]) => Number(this.db.prepare(sql).get(...args)?.n ?? 0);
      if (count('SELECT COUNT(*) AS n FROM attempts') >= 100 ||
          count('SELECT COUNT(*) AS n FROM attempts WHERE phone_tag=?', phoneTag) >= 3 ||
          count('SELECT COUNT(*) AS n FROM attempts WHERE ip_tag=? AND created>?', ipTag, now - 3600_000) >= 10 ||
          count('SELECT COUNT(*) AS n FROM attempts WHERE phone_tag=? AND created>?', phoneTag, now - 60_000) > 0) throw new Error('limit');
      this.db.prepare('INSERT INTO attempts VALUES (?,?,?)').run(phoneTag, ipTag, now);
      this.db.prepare('DELETE FROM challenges WHERE phone=?').run(phone);
      this.db.prepare('INSERT INTO challenges (id,phone,code_hash,expires,consent_policy) VALUES (?,?,?,?,?)').run(id, phone, this.tag(`code:${id}:${code}`), now + CODE_TTL, `/personalnye-dannye/, редакция от ${LEGAL_DATE}`);
      this.db.exec('COMMIT');
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
    try { await this.send(phone, code, ip); }
    catch { this.db.prepare('DELETE FROM challenges WHERE id=?').run(id); throw new Error('unavailable'); }
    return id;
  }
  verify(id: string, code: string): string | null {
    if (!/^[a-zA-Z0-9_-]{32}$/.test(id) || !/^\d{6}$/.test(code)) return null;
    const now = this.now();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const row = this.db.prepare('SELECT * FROM challenges WHERE id=?').get(id) as { phone: string; code_hash: string; expires: number; attempts: number; consent_policy: string } | undefined;
      if (!row || row.expires <= now || row.attempts >= 5) { this.db.exec('COMMIT'); return null; }
      const actual = Buffer.from(this.tag(`code:${id}:${code}`), 'hex');
      const expected = Buffer.from(row.code_hash, 'hex');
      if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
        this.db.prepare('UPDATE challenges SET attempts=attempts+1 WHERE id=?').run(id); this.db.exec('COMMIT'); return null;
      }
      this.db.prepare('DELETE FROM challenges WHERE id=?').run(id);
      this.db.prepare('INSERT INTO users(phone,created,consent_policy,consent_at) VALUES (?,?,?,?) ON CONFLICT(phone) DO UPDATE SET consent_policy=excluded.consent_policy, consent_at=excluded.consent_at').run(row.phone, now, row.consent_policy, now);
      const user = this.db.prepare('SELECT id FROM users WHERE phone=?').get(row.phone)!;
      const token = randomBytes(32).toString('base64url');
      this.db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(this.tokenHash(token), Number(user.id), now + SESSION_TTL);
      this.db.exec('COMMIT'); return token;
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }
  user(token: string): { id: number; phone: string } | null {
    if (!/^[a-zA-Z0-9_-]{43}$/.test(token)) return null;
    return this.db.prepare('SELECT users.id, users.phone FROM sessions JOIN users ON users.id=sessions.user_id WHERE sessions.token_hash=? AND sessions.expires>?').get(this.tokenHash(token), this.now()) as { id: number; phone: string } | undefined ?? null;
  }
  logout(token: string) { if (/^[a-zA-Z0-9_-]{43}$/.test(token)) this.db.prepare('DELETE FROM sessions WHERE token_hash=?').run(this.tokenHash(token)); }
}

let instance: PhoneRegistration | undefined;
export function registration(): PhoneRegistration | null {
  if (process.env.PHONE_REGISTRATION_ENABLED !== 'true') return null;
  const apiId = process.env.SMS_RU_API_ID ?? '', secret = process.env.PHONE_REGISTRATION_SECRET ?? '';
  if (!apiId || Buffer.byteLength(secret) < 32) return null;
  return instance ??= new PhoneRegistration(process.env.REGISTRATION_DATA_DIR ?? '/data/registration', secret,
    (phone, code, ip) => sendSmsCode({ apiId, sender: process.env.SMS_RU_SENDER || undefined }, phone, code, ip));
}
