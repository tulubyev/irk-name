import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BillingDb, FIRST_YEAR_RUB, RENEWAL_RUB } from '../src/billing-db';

test('customer records persist across connections', () => {
  const dir = mkdtempSync(join(tmpdir(), 'irk-billing-'));
  const db = new BillingDb(dir);
  try {
    assert.equal(FIRST_YEAR_RUB, 5000); assert.equal(RENEWAL_RUB, 3000);
    const data = { name: 'Ирина', phone: '79991234567', personSlug: 'ivan-ivanov', note: '', periodStart: '2027-01-01', periodEnd: '2028-01-01' };
    const id = db.save(data);
    db.save({ ...data, id, name: 'Анна' });
    assert.equal(db.get(id)?.name, 'Анна');
    assert.throws(() => db.save({ ...data, personSlug: '../other' }));
    assert.throws(() => db.save({ ...data, periodEnd: '2026-01-01' }));
    assert.throws(() => db.save({ ...data, periodEnd: '2027-02-30' }));
    const other = new BillingDb(dir);
    try { assert.equal(other.list().length, 1); } finally { other.close(); }
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
});
