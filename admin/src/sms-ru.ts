/** Серверный клиент SMS.ru. Коды создаются и проверяются вызывающим сервисом. */
export type SmsRuOptions = {
  apiId: string;
  sender?: string;
  test?: boolean;
  fetch?: typeof globalThis.fetch;
};

export function normalizeRussianPhone(input: string): string | null {
  if (!/^[+\d\s()\-]+$/.test(input)) return null;
  let number = input.replace(/\D/g, '');
  if (number.length === 11 && number.startsWith('8')) number = '7' + number.slice(1);
  return /^79\d{9}$/.test(number) ? number : null;
}

export async function sendSmsCode(
  options: SmsRuOptions,
  phone: string,
  code: string,
  clientIp?: string,
): Promise<void> {
  const to = normalizeRussianPhone(phone);
  if (!to || !/^\d{6}$/.test(code) || !options.apiId.trim()) throw new Error('Invalid SMS request');
  const body = new URLSearchParams({ api_id: options.apiId, to, msg: `${code} — код подтверждения irk.name`, json: '1' });
  if (options.sender) body.set('from', options.sender);
  if (options.test) body.set('test', '1');
  if (clientIp) body.set('ip', clientIp);
  let response: Response;
  try {
    response = await (options.fetch ?? globalThis.fetch)('https://sms.ru/sms/send', {
      method: 'POST', body, signal: AbortSignal.timeout(10_000), redirect: 'error',
    });
  } catch {
    throw new Error('SMS provider unavailable');
  }
  if (!response.ok) throw new Error('SMS provider unavailable');
  let result: { status?: unknown; status_code?: unknown; sms?: Record<string, { status?: unknown; status_code?: unknown }> };
  try { result = await response.json() as typeof result; } catch { throw new Error('Invalid SMS provider response'); }
  if (result?.status !== 'OK' || result.status_code !== 100 || result.sms?.[to]?.status !== 'OK' || result.sms[to].status_code !== 100) {
    throw new Error('SMS provider rejected request');
  }
}
