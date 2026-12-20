import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { ImapFlow } from 'imapflow';
import type { Suggestion } from '../src/suggestions';

const dir = mkdtempSync(join(tmpdir(), 'irk-mail-'));
process.env.SUGGESTIONS_DIR = dir;
process.env.MAIL_FROM = 'editor@example.org';
const { sendReply, messages, syncReplies, readMailPassword } = await import('../src/correspondence');
const { remove, save, get, purgeExpired } = await import('../src/suggestions');
const data = { personName: 'Имя', years: '', activity: '', place: '', about: 'Описание', sources: 'Источник', photo: '', senderName: '', senderEmail: 'reader@example.org', consent: true as const, consentPolicy: 'test' };

test('mail password is read from a bounded regular file, without accepting symlinks', () => {
  const folder = mkdtempSync(join(tmpdir(), 'irk-secret-'));
  try {
    process.env.MAIL_PASSWORD = 'temporary-test-value';
    assert.equal(readMailPassword(), 'temporary-test-value');
    const file = join(folder, 'mail');
    writeFileSync(file, 'dummy-password\n', { mode: 0o600 });
    assert.equal(readMailPassword(file), 'dummy-password');
    assert.throws(() => readMailPassword('relative'), /config/);
    assert.throws(() => readMailPassword(join(folder, 'missing')), /config/);
    symlinkSync(file, join(folder, 'link'));
    assert.throws(() => readMailPassword(join(folder, 'link')), /config/);
    writeFileSync(file, 'a'.repeat(4097));
    assert.throws(() => readMailPassword(file), /config/);
  } finally { delete process.env.MAIL_PASSWORD; rmSync(folder, { recursive: true, force: true }); }
});

test('outgoing replies are recorded once, incoming replies match sender and thread, deletion removes history', async () => {
  try {
    const id = await save(data);
    const s = await get(id) as Suggestion;
    let outgoing = '', sends = 0;
    const send = async (m: { messageId: string; to: string }) => { outgoing = m.messageId; sends++; assert.equal(m.to, 'reader@example.org'); };
    const requestId = 'a'.repeat(32);
    await sendReply(s, 'Здравствуйте!', requestId, send);
    await assert.rejects(sendReply(s, 'Здравствуйте!', requestId, send), /duplicate/);
    assert.equal(sends, 1);
    assert.equal((await messages(id))[0].status, 'sent');
    let source = Buffer.from(`From: reader@example.org\r\nTo: editor@example.org\r\nMessage-ID: <incoming@example.org>\r\nIn-Reply-To: ${outgoing}\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nСпасибо!`);
    const fake = {
      connect: async () => {}, getMailboxLock: async () => ({ release() {} }),
      search: async () => [1], fetchOne: async (_uid: string, query: { size?: boolean }) => query.size ? { size: source.length } : { source },
      logout: async () => {}, close() {},
    } as unknown as ImapFlow;
    assert.equal(await syncReplies(s, () => fake), 1);
    assert.equal(await syncReplies(s, () => fake), 0);
    assert.match((await messages(id))[1].body, /Спасибо/);
    source = Buffer.from(`From: reader@example.org\r\nMessage-ID: <html@example.org>\r\nIn-Reply-To: ${outgoing}\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<p>Здравствуйте!</p>`);
    assert.equal(await syncReplies(s, () => fake), 1);
    assert.ok((await messages(id)).some(m => m.body.includes('без текстовой версии')));
    source = Buffer.from(`From: stranger@example.org\r\nMessage-ID: <other@example.org>\r\nIn-Reply-To: ${outgoing}\r\nContent-Type: text/plain\r\n\r\nNot the sender`);
    assert.equal(await syncReplies(s, () => fake), 0);
    assert.equal((await messages(id)).length, 3);
    source = Buffer.alloc(513 * 1024);
    assert.equal(await syncReplies(s, () => fake), 0);
    await remove(id);
    assert.equal((await messages(id)).length, 0);
    const other = await save(data);
    await sendReply((await get(other))!, 'Ответ', 'b'.repeat(32), send);
    await purgeExpired(Date.now() + 366 * 86_400_000);
    assert.equal((await messages(other)).length, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('ambiguous delivery is retained and cannot be sent twice with the same request', async () => {
  try {
    const id = await save(data), s = (await get(id))!;
    const fail = async () => { throw new Error('timeout'); };
    await assert.rejects(sendReply(s, 'Текст', 'c'.repeat(32), fail), /unknown/);
    assert.equal((await messages(id))[0].status, 'unknown');
    await assert.rejects(sendReply(s, 'Текст', 'c'.repeat(32), fail), /duplicate/);
    await remove(id);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
