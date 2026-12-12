#!/usr/bin/env node
// Запускать только на доверенном компьютере. Значения секретов в stdout не выводятся.
import { randomBytes, createHash } from 'node:crypto';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { dirname, resolve, relative, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const repo = await realpath(resolve(dirname(fileURLToPath(import.meta.url)), '..'));
const index = process.argv.indexOf('--out-dir');
if (index < 0 || !process.argv[index + 1]) throw new Error('Укажите --out-dir вне репозитория');
const destination = resolve(process.argv[index + 1]);
const insideRepo = path => { const rel = relative(repo, path); return rel === '' || (!rel.startsWith('..' + '/') && rel !== '..' && !isAbsolute(rel)); };
if (insideRepo(destination)) throw new Error('Секреты нельзя создавать в репозитории');
await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
// Сначала разрешаем реальный путь родителя: симлинк не должен вести обратно в git.
if (insideRepo(resolve(await realpath(dirname(destination)), destination.split('/').pop()))) throw new Error('Каталог ведёт в репозиторий');
await mkdir(destination, { mode: 0o700 }); // намеренно без recursive: не перезаписывать набор
function base32(bytes) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let result = '', acc = 0, bits = 0;
  for (const byte of bytes) {
    acc = (acc << 8) | byte; bits += 8;
    while (bits >= 5) { bits -= 5; result += alphabet[(acc >>> bits) & 31]; acc &= (1 << bits) - 1; }
  }
  if (bits) result += alphabet[(acc << (5 - bits)) & 31];
  return result;
}
const secret = base32(randomBytes(20));
const codes = Array.from({ length: 10 }, () => randomBytes(16).toString('hex').match(/.{8}/g).join('-'));
const hashes = codes.map(code => createHash('sha256').update('irk-name-recovery:').update(code.replaceAll('-', '')).digest('hex'));
const uri = new URL('otpauth://totp/irk.name:admin');
for (const [k, v] of Object.entries({ secret, issuer: 'irk.name', algorithm: 'SHA1', digits: '6', period: '30' })) uri.searchParams.set(k, v);
const files = {
  'admin-2fa.env': `ADMIN_2FA_REQUIRED=true\nADMIN_TOTP_SECRET=${secret}\nADMIN_RECOVERY_HASHES=${hashes.join(',')}\nADMIN_SESSION_SECRET=${randomBytes(32).toString('hex')}\n`,
  'recovery-codes.txt': codes.join('\n') + '\n',
  'enroll.txt': `Сервис: irk.name\nУчётная запись: admin\nТип: TOTP, 6 цифр, 30 секунд, SHA1\nКлюч для ручного добавления в приложение: ${secret}\nProvisioning URI: ${uri.href}\n`,
};
for (const [name, content] of Object.entries(files)) await writeFile(join(destination, name), content, { flag: 'wx', mode: 0o600 });
console.log(`Набор 2FA создан: ${destination}`);
console.log('enroll.txt — добавить в приложение; recovery-codes.txt — хранить офлайн; admin-2fa.env — параметры сервера. Не отправляйте файлы в чат.');
