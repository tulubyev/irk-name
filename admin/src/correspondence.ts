import { createHash, randomBytes } from 'node:crypto';
import { constants, closeSync, fstatSync, openSync, readFileSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import nodemailer from 'nodemailer';
import { ImapFlow } from 'imapflow';
import PostalMime from 'postal-mime';
import { SUGGESTIONS_DIR, isId, type Suggestion } from './suggestions';

export type Message = { id: string; direction: 'out' | 'in'; body: string; createdAt: string; messageId: string; status: 'sending' | 'sent' | 'unknown' | 'received' };
const MAX_BODY = 6000;
const MAX_SOURCE = 512 * 1024;
const dirFor = (id: string) => {
  if (!isId(id)) throw new Error('invalid');
  return join(SUGGESTIONS_DIR, '.correspondence', id);
};
const pathFor = (id: string, key: string) => {
  if (!/^[a-f0-9]{64}$/.test(key)) throw new Error('invalid');
  return join(dirFor(id), `${key}.json`);
};
const digest = (s: string) => createHash('sha256').update(s).digest('hex');

export function mailConfigured() {
  return process.env.MAIL_ENABLED === 'true' && Boolean(process.env.MAIL_FROM && process.env.MAIL_SMTP_HOST && process.env.MAIL_SMTP_USER && process.env.MAIL_IMAP_HOST && process.env.MAIL_IMAP_USER && (process.env.MAIL_PASSWORD_FILE || process.env.MAIL_PASSWORD));
}
export function readMailPassword(path = process.env.MAIL_PASSWORD_FILE ?? ''): string {
  if (!path) {
    const password = process.env.MAIL_PASSWORD ?? '';
    if (!password || password.length > 4096 || /[\0\r\n]/.test(password)) throw new Error('config');
    return password;
  }
  if (!path.startsWith('/')) throw new Error('config');
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size === 0 || stat.size > 4096) throw new Error('config');
    const password = readFileSync(fd, 'utf8').replace(/\r?\n$/, '');
    if (!password || password.includes('\0')) throw new Error('config');
    return password;
  } catch { throw new Error('config'); } finally { if (fd !== undefined) closeSync(fd); }
}
function port(env: string, fallback: number) {
  const n = Number(process.env[env] || fallback);
  if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error('config');
  return n;
}
async function ensureDir(id: string) { await mkdir(dirFor(id), { recursive: true, mode: 0o700 }); }
async function writeMessage(id: string, msg: Message, exclusive = false) {
  const target = pathFor(id, msg.id);
  if (exclusive) { await writeFile(target, JSON.stringify(msg), { mode: 0o600, flag: 'wx' }); return; }
  const tmp = `${target}.${randomBytes(8).toString('hex')}.tmp`;
  try { await writeFile(tmp, JSON.stringify(msg), { mode: 0o600, flag: 'wx' }); await rename(tmp, target); }
  finally { await rm(tmp, { force: true }); }
}
export async function messages(id: string): Promise<Message[]> {
  let names: string[];
  try { names = await readdir(dirFor(id)); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []; throw e; }
  const result: Message[] = [];
  for (const name of names.filter(n => /^[a-f0-9]{64}\.json$/.test(n)).slice(0, 1000)) {
    try { result.push(JSON.parse(await readFile(join(dirFor(id), name), 'utf8')) as Message); } catch { /* неполные файлы не показываем */ }
  }
  return result.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}
export async function deleteConversation(id: string) { await rm(dirFor(id), { recursive: true, force: true }); }

type Sender = (message: { to: string; subject: string; text: string; messageId: string; inReplyTo?: string; references: string[] }) => Promise<void>;
function smtpSender(): Sender {
  const smtpPort = port('MAIL_SMTP_PORT', 465);
  const transport = nodemailer.createTransport({
    host: process.env.MAIL_SMTP_HOST!, port: smtpPort, secure: smtpPort === 465,
    requireTLS: smtpPort !== 465, auth: { user: process.env.MAIL_SMTP_USER!, pass: readMailPassword() },
    connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 30_000,
  });
  return async (m) => { await transport.sendMail({ from: process.env.MAIL_FROM!, ...m }); };
}
export async function sendReply(s: Suggestion, text: string, requestId: string, send: Sender = smtpSender()): Promise<void> {
  if (!/^[a-f0-9]{32}$/.test(requestId) || !s.senderEmail || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(s.senderEmail)) throw new Error('invalid');
  text = text.trim();
  if (!text || text.length > MAX_BODY) throw new Error('invalid');
  const from = process.env.MAIL_FROM ?? '';
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(from)) throw new Error('config');
  await ensureDir(s.id);
  const existing = await messages(s.id);
  const references = existing.map(m => m.messageId).filter(x => /^<[^\s<>]+>$/.test(x)).slice(-20);
  const lastIncoming = existing.filter(m => m.direction === 'in' && /^<[^\s<>]+>$/.test(m.messageId)).at(-1)?.messageId;
  const msg: Message = { id: digest(`out:${requestId}`), direction: 'out', body: text, createdAt: new Date().toISOString(), messageId: `<irk.${requestId}@${from.split('@')[1]}>`, status: 'sending' };
  try { await writeMessage(s.id, msg, true); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('duplicate'); throw e; }
  try {
    await send({ to: s.senderEmail, subject: `Ваше предложение на irk.name: ${s.personName}`, text, messageId: msg.messageId, inReplyTo: lastIncoming, references });
    msg.status = 'sent';
  } catch { msg.status = 'unknown'; await writeMessage(s.id, msg); throw new Error('unknown'); }
  await writeMessage(s.id, msg);
}

export async function syncReplies(s: Suggestion, factory?: () => ImapFlow): Promise<number> {
  if (!s.senderEmail) throw new Error('invalid');
  const thread = await messages(s.id);
  const ids = thread.filter(m => m.direction === 'out').map(m => m.messageId).filter(x => /^<[^\s<>]+>$/.test(x)).slice(-20);
  if (!ids.length) return 0;
  await ensureDir(s.id);
  const client = factory ? factory() : new ImapFlow({ host: process.env.MAIL_IMAP_HOST!, port: port('MAIL_IMAP_PORT', 993), secure: true, auth: { user: process.env.MAIL_IMAP_USER!, pass: readMailPassword() }, logger: false, connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 30_000 });
  let added = 0;
  try {
    await client.connect();
    const lock = await client.getMailboxLock('INBOX', { readOnly: true });
    try {
      const uids = new Set<number>();
      for (const id of ids) for (const field of ['in-reply-to', 'references']) {
        const found = await client.search({ header: { [field]: id } }, { uid: true });
        if (Array.isArray(found)) found.slice(-100).forEach(n => uids.add(n));
        else if (found === false) throw new Error('search');
      }
      for (const uid of [...uids].sort((a, b) => b - a).slice(0, 100)) {
        const meta = await client.fetchOne(uid.toString(), { size: true }, { uid: true });
        if (!meta || !meta.size || meta.size > MAX_SOURCE) continue;
        const raw = await client.fetchOne(uid.toString(), { source: true }, { uid: true });
        if (!raw || !raw.source || raw.source.length > MAX_SOURCE) continue;
        const email = await PostalMime.parse(raw.source);
        if (email.from?.address?.toLowerCase() !== s.senderEmail.toLowerCase()) continue;
        const refs = `${email.inReplyTo ?? ''} ${email.references ?? ''}`;
        if (!ids.some(id => refs.split(/\s+/).includes(id))) continue;
        const body = ((email.text ?? '').trim() || (email.html ? 'Письмо без текстовой версии. Откройте его в почтовом ящике.' : '')).slice(0, MAX_BODY);
        if (!body) continue;
        const msg: Message = { id: digest(`in:${email.messageId || createHash('sha256').update(raw.source).digest('hex')}`), direction: 'in', body, createdAt: email.date && !Number.isNaN(Date.parse(email.date)) ? new Date(email.date).toISOString() : new Date().toISOString(), messageId: email.messageId ?? '', status: 'received' };
        try { await writeMessage(s.id, msg, true); added++; } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; }
      }
    } finally { lock.release(); }
  } finally { await client.logout().catch(() => client.close()); }
  return added;
}
