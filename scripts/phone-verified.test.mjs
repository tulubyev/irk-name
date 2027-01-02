import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

// Exercise the actual inline form script without making SMS requests.
test('verified mark follows the confirmed number, retries and expiry', async () => {
  const source = await readFile(new URL('../src/pages/predlozhit/index.astro', import.meta.url), 'utf8');
  const script = source.match(/<script is:inline>([\s\S]*?)<\/script>/)?.[1];
  assert.ok(script);
  assert.match(source, /id="phone-verified"[^>]*hidden[^>]*aria-hidden="true"/);
  const elements = new Map();
  const element = (id) => {
    if (!elements.has(id)) elements.set(id, { value: '', hidden: false, disabled: false, checked: false, textContent: '', listeners: {}, addEventListener(type, cb) { this.listeners[type] = cb; }, focus() {} });
    return elements.get(id);
  };
  element('phone-verified').hidden = true;
  element('consent').checked = true;
  let now = 1_800_000_000_000, verifyOK = true, timer;
  const doc = { getElementById: element, querySelector: () => ({}), addEventListener() {} };
  const fetch = async (url) => ({ ok: !url.endsWith('/verify') || verifyOK, json: async () => url.endsWith('/send') ? { challenge: 'challenge' } : verifyOK ? { ok: true } : { error: 'invalid' } });
  runInNewContext(script, { document: doc, location: { search: '' }, URLSearchParams, fetch, Date: { now: () => now }, setTimeout(fn) { timer = fn; return 1; }, clearTimeout() { timer = undefined; } });
  const phone = element('senderPhone'), send = element('phone-send'), verify = element('phone-verify'), mark = element('phone-verified'), proof = element('phone-challenge'), otp = element('phone-code');
  phone.value = '+7 999 123-45-67';
  await send.listeners.click();
  assert.equal(mark.hidden, true);
  otp.value = '123456'; await verify.listeners.click();
  assert.equal(mark.hidden, false);
  assert.equal(proof.value, 'challenge');
  phone.value = '+7 999 123-45-68'; phone.listeners.input();
  assert.equal(mark.hidden, true);
  assert.equal(proof.value, '');
  await send.listeners.click(); otp.value = '123456'; verifyOK = false; await verify.listeners.click();
  assert.equal(mark.hidden, true);
  verifyOK = true; await verify.listeners.click();
  assert.equal(mark.hidden, false);
  await send.listeners.click();
  assert.equal(mark.hidden, true, 'requesting another code clears the mark');
  otp.value = '123456'; await verify.listeners.click();
  now += 29 * 60_000 + 55_000; timer();
  assert.equal(mark.hidden, true);
  assert.equal(proof.value, '');
  let prevented = false;
  element('forma').listeners.submit({ preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
});
