import { DatabaseSync } from 'node:sqlite';
import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

export const FIRST_YEAR_RUB = 5000;
export const RENEWAL_RUB = 3000;
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export function validSlug(s: string): boolean { return s.length <= 120 && SLUG.test(s); }

export class BillingDb {
  private db: DatabaseSync;
  constructor(dir: string) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
    this.db = new DatabaseSync(join(dir, 'records.sqlite'));
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS customers (
        id INTEGER PRIMARY KEY, name TEXT NOT NULL, phone TEXT NOT NULL DEFAULT '',
        person_slug TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '',
        period_start TEXT NOT NULL DEFAULT '', period_end TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS test_payments (
        id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL REFERENCES customers(id),
        purpose TEXT NOT NULL CHECK(purpose IN ('first','renewal')),
        amount_rub INTEGER NOT NULL, request_id TEXT NOT NULL UNIQUE,
        status TEXT NOT NULL, provider_id TEXT UNIQUE, confirmation_url TEXT,
        created_ms INTEGER NOT NULL, updated_ms INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS test_payment_one_active
        ON test_payments(customer_id,purpose)
        WHERE status IN ('initiating','pending','unknown','waiting_for_capture');`);
  }
  close() { this.db.close(); }
  list() { return this.db.prepare('SELECT * FROM customers ORDER BY id DESC').all() as Customer[]; }
  get(id: number) { return this.db.prepare('SELECT * FROM customers WHERE id = ?').get(id) as Customer | undefined; }
  save(input: { id?: number; name: string; phone: string; personSlug: string; note: string; periodStart: string; periodEnd: string }): number {
    const { id, name, phone, personSlug, note, periodStart, periodEnd } = input;
    const date = (value: string) => value === '' || (/^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value);
    if (!name.trim() || name.length > 200 || phone.length > 30 || note.length > 1000 || (personSlug !== '' && !validSlug(personSlug)) || !date(periodStart) || !date(periodEnd) || (!!periodStart !== !!periodEnd) || (periodStart && periodEnd < periodStart)) throw new Error('Некорректные данные');
    if (id !== undefined) {
      if (!Number.isSafeInteger(id) || id < 1) throw new Error('Некорректный номер');
      const result = this.db.prepare('UPDATE customers SET name=?, phone=?, person_slug=?, note=?, period_start=?, period_end=? WHERE id=?').run(name.trim(), phone.trim(), personSlug, note.trim(), periodStart, periodEnd, id);
      if (!result.changes) throw new Error('Запись не найдена');
      return id;
    }
    return Number(this.db.prepare('INSERT INTO customers (name,phone,person_slug,note,period_start,period_end) VALUES (?,?,?,?,?,?)').run(name.trim(), phone.trim(), personSlug, note.trim(), periodStart, periodEnd).lastInsertRowid);
  }

  payments(customerId: number) { return this.db.prepare('SELECT * FROM test_payments WHERE customer_id=? ORDER BY id DESC').all(customerId) as TestPayment[]; }
  payment(id: number) { return this.db.prepare('SELECT * FROM test_payments WHERE id=?').get(id) as TestPayment | undefined; }
  startPayment(customerId: number, purpose: PaymentPurpose, requestId: string, now = Date.now()): TestPayment {
    if (!this.get(customerId) || !['first', 'renewal'].includes(purpose) || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(requestId)) throw new Error('invalid');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const existing = this.db.prepare('SELECT * FROM test_payments WHERE request_id=?').get(requestId) as TestPayment | undefined;
      if (existing && (existing.customer_id !== customerId || existing.purpose !== purpose)) throw new Error('invalid');
      const active = this.db.prepare("SELECT * FROM test_payments WHERE customer_id=? AND purpose=? AND status IN ('initiating','pending','unknown','waiting_for_capture') ORDER BY id DESC LIMIT 1").get(customerId, purpose) as TestPayment | undefined;
      if (existing || active) { this.db.exec('COMMIT'); return (existing ?? active)!; }
      const result = this.db.prepare("INSERT INTO test_payments(customer_id,purpose,amount_rub,request_id,status,created_ms,updated_ms) VALUES(?,?,?,?,'initiating',?,?)").run(customerId, purpose, purpose === 'first' ? FIRST_YEAR_RUB : RENEWAL_RUB, requestId, now, now);
      const payment = this.payment(Number(result.lastInsertRowid))!;
      this.db.exec('COMMIT'); return payment;
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }
  markUnknown(id: number, now = Date.now()) {
    this.db.prepare("UPDATE test_payments SET status='unknown',updated_ms=? WHERE id=? AND status='initiating'").run(now, id);
  }
  updatePayment(id: number, status: PaymentStatus, providerId: string, url: string | null, now = Date.now()) {
    if (!/^[a-zA-Z0-9-]{1,100}$/.test(providerId) || !['pending','waiting_for_capture','succeeded','canceled'].includes(status)) throw new Error('invalid');
    const previous = this.payment(id);
    if (!previous || (previous.provider_id && previous.provider_id !== providerId)) throw new Error('invalid');
    if (['succeeded', 'canceled'].includes(previous.status) && status !== previous.status) throw new Error('invalid');
    this.db.prepare('UPDATE test_payments SET status=?,provider_id=?,confirmation_url=?,updated_ms=? WHERE id=?').run(status, providerId, url, now, id);
  }

}

export type PaymentPurpose = 'first' | 'renewal';
export type PaymentStatus = 'pending' | 'waiting_for_capture' | 'succeeded' | 'canceled';
export type TestPayment = { id: number; customer_id: number; purpose: PaymentPurpose; amount_rub: number; request_id: string; status: string; provider_id: string | null; confirmation_url: string | null; created_ms: number; updated_ms: number };

export type Customer = { id: number; name: string; phone: string; person_slug: string; note: string; period_start: string; period_end: string };

let db: BillingDb | undefined;
export function billingDb() { return db ??= new BillingDb(process.env.BILLING_DATA_DIR ?? '/data/billing'); }

export function registeredPhones(): { id: number; phone: string }[] {
  const file = join(process.env.REGISTRATION_DATA_DIR ?? '/data/registration', 'registration.sqlite');
  if (!existsSync(file)) return [];
  const readonly = new DatabaseSync(file, { readOnly: true });
  try { return readonly.prepare('SELECT id, phone FROM users ORDER BY id DESC').all() as { id: number; phone: string }[]; }
  finally { readonly.close(); }
}
