import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { chmodSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { normalizeRussianPhone, sendSmsCode } from './sms-ru';

const DAY = 86_400_000;
const CODE_TTL = 5 * 60_000;
const VERIFIED_TTL = 30 * 60_000;
type Sender = (phone: string, code: string, ip: string) => Promise<void>;

/** Подтверждение контакта для одной заявки, без создания учётной записи. */
export class SuggestionPhone {
  private db: DatabaseSync;
  constructor(dir: string, private secret: string, private send: Sender, private now = () => Date.now()) {
    if (Buffer.byteLength(secret) < 32) throw new Error('invalid configuration');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
    this.db = new DatabaseSync(join(dir, 'suggestion-phone.sqlite'));
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS attempts (phone_tag TEXT NOT NULL, ip_tag TEXT NOT NULL, created INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS attempts_time ON attempts(created);
      CREATE TABLE IF NOT EXISTS challenges (
        id TEXT PRIMARY KEY, phone TEXT NOT NULL, code_hash TEXT NOT NULL,
        expires INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, verified INTEGER NOT NULL DEFAULT 0
      );`);
    this.cleanup();
  }
  close() { this.db.close(); }
  cleanup() {
    const now = this.now();
    this.db.prepare('DELETE FROM attempts WHERE created < ?').run(now - DAY);
    this.db.prepare('DELETE FROM challenges WHERE expires < ?').run(now);
  }
  private tag(v: string) { return createHmac('sha256', this.secret).update(v).digest('hex'); }

  async request(phoneInput: string, ip: string): Promise<string> {
    const phone = normalizeRussianPhone(phoneInput);
    if (!phone) throw new Error('invalid');
    const now = this.now(), phoneTag = this.tag(`phone:${phone}`), ipTag = this.tag(`ip:${ip}`);
    const id = randomBytes(24).toString('base64url');
    const code = String(randomInt(100000, 1000000));
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('DELETE FROM attempts WHERE created < ?').run(now - DAY);
      this.db.prepare('DELETE FROM challenges WHERE expires < ?').run(now);
      const count = (sql: string, ...args: (string | number)[]) => Number(this.db.prepare(sql).get(...args)?.n ?? 0);
      if (count('SELECT COUNT(*) AS n FROM attempts') >= 100 ||
          count('SELECT COUNT(*) AS n FROM attempts WHERE phone_tag=?', phoneTag) >= 3 ||
          count('SELECT COUNT(*) AS n FROM attempts WHERE ip_tag=? AND created>?', ipTag, now - 3600_000) >= 10 ||
          count('SELECT COUNT(*) AS n FROM attempts WHERE phone_tag=? AND created>?', phoneTag, now - 60_000) > 0) throw new Error('limit');
      this.db.prepare('INSERT INTO attempts VALUES (?,?,?)').run(phoneTag, ipTag, now);
      this.db.prepare('DELETE FROM challenges WHERE phone=?').run(phone);
      this.db.prepare('INSERT INTO challenges (id,phone,code_hash,expires) VALUES (?,?,?,?)').run(id, phone, this.tag(`code:${id}:${code}`), now + CODE_TTL);
      this.db.exec('COMMIT');
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
    try { await this.send(phone, code, ip); }
    catch { this.db.prepare('DELETE FROM challenges WHERE id=?').run(id); throw new Error('unavailable'); }
    return id;
  }

  verify(id: string, code: string): boolean {
    if (!/^[a-zA-Z0-9_-]{32}$/.test(id) || !/^\d{6}$/.test(code)) return false;
    const now = this.now();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const row = this.db.prepare('SELECT code_hash, expires, attempts, verified FROM challenges WHERE id=?').get(id) as { code_hash: string; expires: number; attempts: number; verified: number } | undefined;
      if (!row || row.expires <= now || row.attempts >= 5 || row.verified) { this.db.exec('COMMIT'); return false; }
      const expected = Buffer.from(row.code_hash, 'hex'), actual = Buffer.from(this.tag(`code:${id}:${code}`), 'hex');
      if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
        this.db.prepare('UPDATE challenges SET attempts=attempts+1 WHERE id=?').run(id);
        this.db.exec('COMMIT'); return false;
      }
      this.db.prepare('UPDATE challenges SET verified=1, code_hash=?, expires=? WHERE id=?').run('', now + VERIFIED_TTL, id);
      this.db.exec('COMMIT'); return true;
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }

  private valid(id: string, phoneInput: string): string | null {
    const phone = normalizeRussianPhone(phoneInput);
    if (!phone || !/^[a-zA-Z0-9_-]{32}$/.test(id)) return null;
    const row = this.db.prepare('SELECT phone FROM challenges WHERE id=? AND verified=1 AND expires>?').get(id, this.now());
    return row?.phone === phone ? phone : null;
  }
  peek(id: string, phoneInput: string): string | null { return this.valid(id, phoneInput); }
  consume(id: string, phoneInput: string): string | null {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const phone = this.valid(id, phoneInput);
      if (phone) this.db.prepare('DELETE FROM challenges WHERE id=?').run(id);
      this.db.exec('COMMIT'); return phone;
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }
}

let instance: SuggestionPhone | undefined;
export function suggestionPhone(): SuggestionPhone | null {
  if (process.env.SUGGEST_PHONE_ENABLED !== 'true') return null;
  const apiId = process.env.SMS_RU_API_ID ?? '', secret = process.env.SUGGEST_PHONE_SECRET ?? '';
  if (!apiId || Buffer.byteLength(secret) < 32) return null;
  return instance ??= new SuggestionPhone(process.env.SUGGEST_PHONE_DATA_DIR ?? '/data/suggestion-phone', secret,
    (phone, code, ip) => sendSmsCode({ apiId, sender: process.env.SMS_RU_SENDER || undefined }, phone, code, ip));
}
