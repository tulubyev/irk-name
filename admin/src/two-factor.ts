import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function decodeSecret(secret: string): Buffer {
  const value = secret.toUpperCase().replace(/\s/g, '').replace(/=+$/, '');
  if (!/^[A-Z2-7]{32,128}$/.test(value)) throw new Error('Некорректный ADMIN_TOTP_SECRET');
  let bits = 0, acc = 0;
  const bytes: number[] = [];
  for (const char of value) {
    acc = (acc << 5) | ALPHABET.indexOf(char); bits += 5;
    if (bits >= 8) { bits -= 8; bytes.push((acc >>> bits) & 255); acc &= (1 << bits) - 1; }
  }
  if (bytes.length < 20 || acc !== 0) throw new Error('Некорректный ADMIN_TOTP_SECRET');
  return Buffer.from(bytes);
}
function codeAt(secret: Buffer, step: number, digits: 6 | 8): string {
  const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac('sha1', secret).update(counter).digest();
  const offset = digest[digest.length - 1] & 15;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % (10 ** digits)).padStart(digits, '0');
}
export function generateTotp(secret: string, now = Date.now(), digits: 6 | 8 = 6): string {
  return codeAt(decodeSecret(secret), Math.floor(now / 30000), digits);
}
function normalizedRecovery(code: string): string { return code.replace(/[\s-]/g, '').toLowerCase(); }
export function recoveryHash(code: string): string {
  const value = normalizedRecovery(code);
  if (!/^[a-f0-9]{32}$/.test(value)) throw new Error('Некорректный резервный код');
  return createHash('sha256').update('irk-name-recovery:').update(value).digest('hex');
}
export function validateTwoFactorOptions(options: { secret: string; recoveryHashes: string[] }): void {
  decodeSecret(options.secret);
  if (options.recoveryHashes.length < 1 || options.recoveryHashes.length > 20 ||
      options.recoveryHashes.some(h => !/^[a-f0-9]{64}$/.test(h)) ||
      new Set(options.recoveryHashes).size !== options.recoveryHashes.length) {
    throw new Error('Некорректный ADMIN_RECOVERY_HASHES');
  }
}
export function configureTwoFactor(env: NodeJS.ProcessEnv, defaultDir: string) {
  const flag = env.ADMIN_2FA_REQUIRED ?? 'false';
  if (flag !== 'true' && flag !== 'false') throw new Error('ADMIN_2FA_REQUIRED должен быть true или false');
  const options = {
    required: flag === 'true', secret: env.ADMIN_TOTP_SECRET ?? '',
    recoveryHashes: (env.ADMIN_RECOVERY_HASHES ?? '').split(',').map(s => s.trim()).filter(Boolean),
    stateFile: join(env.ADMIN_AUTH_DIR ?? defaultDir, '2fa-state.json'),
  };
  if (options.required) validateTwoFactorOptions(options);
  return options;
}
interface Options { secret: string; recoveryHashes: string[]; stateFile: string }
interface State { version: 1; secretId: string; lastStep: number; usedRecovery: string[] }
const equal = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Один общий администратор. Файловая блокировка защищает от параллельного применения кода. */
export class TwoFactor {
  private key: Buffer;
  private secretId: string;
  private queue: Promise<void> = Promise.resolve();
  constructor(private options: Options) {
    validateTwoFactorOptions(options);
    this.key = decodeSecret(options.secret);
    this.secretId = createHash('sha256').update(this.key).digest('hex');
  }
  private async readState(): Promise<State> {
    let raw: string;
    try { raw = await readFile(this.options.stateFile, 'utf8'); }
    catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { version: 1, secretId: this.secretId, lastStep: -1, usedRecovery: [] };
      throw e;
    }
    const state = JSON.parse(raw) as State;
    if (state.version !== 1 || !/^[a-f0-9]{64}$/.test(state.secretId) || !Number.isSafeInteger(state.lastStep) || state.lastStep < -1 ||
        !Array.isArray(state.usedRecovery) || state.usedRecovery.some(h => typeof h !== 'string' || !/^[a-f0-9]{64}$/.test(h))) {
      throw new Error('Некорректное состояние 2FA');
    }
    // Ротация TOTP сбрасывает только счётчик времени. Использованные recovery не возвращаются.
    if (state.secretId !== this.secretId) { state.secretId = this.secretId; state.lastStep = -1; }
    return state;
  }
  verifyAndConsume(input: string, now?: number): Promise<boolean> {
    const operation = this.queue.then(() => this.consume(input, now));
    this.queue = operation.then(() => {}, () => {});
    return operation;
  }
  private async consume(input: string, now?: number): Promise<boolean> {
    if (typeof input !== 'string' || input.length > 80) return false;
    const code = input.trim();
    if (!/^\d{6}$/.test(code) && !/^[a-f0-9]{32}$/.test(normalizedRecovery(code))) return false;
    await mkdir(dirname(this.options.stateFile), { recursive: true, mode: 0o700 });
    const lockFile = `${this.options.stateFile}.lock`;
    let lock;
    for (let attempt = 0; attempt < 40; attempt++) {
      try { lock = await open(lockFile, 'wx', 0o600); break; }
      catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
        await delay(25);
      }
    }
    if (!lock) throw new Error('Состояние 2FA занято');
    try {
      const state = await this.readState();
      let accepted = false;
      if (/^\d{6}$/.test(code)) {
        const step = Math.floor((now ?? Date.now()) / 30000);
        for (const candidate of [step, step - 1, step + 1]) {
          if (candidate >= 0 && candidate > state.lastStep && equal(codeAt(this.key, candidate, 6), code)) {
            state.lastStep = candidate; accepted = true; break;
          }
        }
      } else {
        const hash = recoveryHash(code);
        if (this.options.recoveryHashes.some(h => equal(h, hash)) && !state.usedRecovery.includes(hash)) {
          state.usedRecovery.push(hash); accepted = true;
        }
      }
      if (!accepted) return false;
      const temporary = `${this.options.stateFile}.${randomUUID()}.tmp`;
      try {
        const file = await open(temporary, 'wx', 0o600);
        try { await file.writeFile(JSON.stringify(state)); await file.sync(); }
        finally { await file.close(); }
        await rename(temporary, this.options.stateFile);
        // Подтверждаем потребление кода до выдачи сессии, в том числе при сбое питания.
        const directory = await open(dirname(this.options.stateFile), 'r');
        try { await directory.sync(); } finally { await directory.close(); }
      } finally { await unlink(temporary).catch(() => {}); }
      return true;
    } finally {
      await lock.close();
      await unlink(lockFile);
    }
  }
}
