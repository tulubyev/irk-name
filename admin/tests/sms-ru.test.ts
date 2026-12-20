import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { normalizeRussianPhone, sendSmsCode } from '../src/sms-ru';

test('normalizes Russian mobile numbers and rejects invalid input', () => {
  assert.equal(normalizeRussianPhone('8 (999) 123-45-67'), '79991234567');
  assert.equal(normalizeRussianPhone('+7 999 123-45-67'), '79991234567');
  assert.equal(normalizeRussianPhone('+1 999 123-45-67'), null);
  assert.equal(normalizeRussianPhone('+7 999 123-45-67 ext 123'), null);
});

test('sends a POST to SMS.ru and checks recipient status', async () => {
  let payload = '';
  const mock: typeof fetch = async (input, init) => {
    assert.equal(input, 'https://sms.ru/sms/send');
    assert.equal(init?.method, 'POST');
    payload = String(init?.body);
    return Response.json({ status: 'OK', status_code: 100, sms: { '79991234567': { status: 'OK', status_code: 100 } } });
  };
  await sendSmsCode({ apiId: 'test-key', test: true, fetch: mock }, '+7 999 123-45-67', '123456', '192.0.2.1');
  const body = new URLSearchParams(payload);
  assert.equal(body.get('api_id'), 'test-key');
  assert.equal(body.get('to'), '79991234567');
  assert.equal(body.get('test'), '1');
  assert.equal(body.get('ip'), '192.0.2.1');
  assert.match(body.get('msg')!, /123456/);
});

test('fails closed for rejection, invalid response, network error and invalid input', async () => {
  const mock: typeof fetch = async () => Response.json({ status: 'OK', status_code: 100, sms: { '79991234567': { status: 'ERROR', status_code: 207 } } });
  await assert.rejects(sendSmsCode({ apiId: 'secret', fetch: mock }, '79991234567', '123456'), /rejected/);
  await assert.rejects(sendSmsCode({ apiId: 'secret', fetch: async () => new Response('bad') }, '79991234567', '123456'), /Invalid SMS provider response/);
  await assert.rejects(sendSmsCode({ apiId: 'secret', fetch: async () => { throw new Error('secret'); } }, '79991234567', '123456'), /^Error: SMS provider unavailable$/);
  await assert.rejects(sendSmsCode({ apiId: 'secret', fetch: mock }, '79991234567', '123'), /Invalid SMS request/);
});
