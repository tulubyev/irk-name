import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Suggestion } from '../src/suggestions';

process.env.ADMIN_PASSWORD_HASH = 'test';
process.env.ADMIN_SESSION_SECRET = 'x'.repeat(64);
process.env.ADMIN_STORE = 'fs';
const { suggestionPage } = await import('../src/views');

const suggestion: Suggestion = {
  id: '1797746921476-98d8c9b9', createdAt: '2026-12-20T08:00:00Z', personName: 'Имя',
  years: '', activity: '', place: '', about: 'Описание', sources: 'Источники', photo: '',
  senderName: '', senderEmail: '', consent: true, consentPolicy: 'test',
};

test('contact section distinguishes missing, unrecorded and verified phone', async () => {
  const missing = String(await suggestionPage(suggestion));
  assert.match(missing, /Телефон для связи/);
  assert.match(missing, /Не указан/);
  const legacy = String(await suggestionPage({ ...suggestion, senderPhone: '79991234567' }));
  assert.match(legacy, /79991234567/);
  assert.match(legacy, /Отметка о подтверждении не сохранена/);
  assert.doesNotMatch(legacy, /Подтверждён по SMS/);
  const verified = String(await suggestionPage({ ...suggestion, senderPhone: '79991234567', senderPhoneVerified: true }));
  assert.match(verified, /Подтверждён по SMS/);
  const paid = String(await suggestionPage({ ...suggestion, paidInterest: true }));
  assert.match(paid, /интересует платная подготовка/i);
  const hostile = String(await suggestionPage(suggestion, [{ id: 'a', direction: 'in', status: 'received', createdAt: '2026-12-20T08:00:00Z', messageId: '', body: '<script>alert(1)</script>' }]));
  assert.doesNotMatch(hostile, /<script>alert\(1\)<\/script>/);
  assert.match(hostile, /&lt;script&gt;/);
});


test('paid interest is optional and preserved without implying payment', async () => {
  const { validate } = await import('../src/suggestions');
  const base = { personName: 'Имя', senderName: 'Автор', senderEmail: 'author@example.org', consent: 'on' };
  const free = validate(base); assert.equal(free.ok, true);
  if (free.ok) assert.equal(free.data.paidInterest, undefined);
  const paid = validate({ ...base, paidInterest: 'on' }); assert.equal(paid.ok, true);
  if (paid.ok) assert.equal(paid.data.paidInterest, true);
  assert.equal(validate({ ...base, paidInterest: 'malicious' }).ok, false);
});
