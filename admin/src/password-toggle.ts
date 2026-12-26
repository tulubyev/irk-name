import { createHash } from 'node:crypto';

// Этот статический скрипт разрешается в CSP только по своему точному хэшу.
export const PASSWORD_TOGGLE_SCRIPT = `(() => {
  const password = document.getElementById('password');
  const toggle = document.getElementById('show-password');
  if (!password || !toggle) return;
  toggle.hidden = false;
  toggle.addEventListener('click', () => {
    const show = password.type === 'password';
    password.type = show ? 'text' : 'password';
    const label = show ? 'Скрыть пароль' : 'Показать пароль';
    toggle.setAttribute('aria-label', label);
    toggle.setAttribute('title', label);
    toggle.setAttribute('aria-pressed', String(show));
  });
})();`;

export const PASSWORD_TOGGLE_CSP = `'sha256-${createHash('sha256').update(PASSWORD_TOGGLE_SCRIPT).digest('base64')}'`;
