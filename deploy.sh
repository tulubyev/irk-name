#!/usr/bin/env bash
# Ручной запуск только уже проверенного коммита: bash deploy.sh <полный SHA>.
# Обновление Git выполняется отдельно; автодеплой до отдельной настройки отключён.
set -euo pipefail
cd "$(dirname "$0")"

EXPECTED=${1:-}
if [[ $# != 1 || ! "$EXPECTED" =~ ^[0-9a-f]{40}$ ]]; then
  echo 'Укажите один полный SHA проверенного коммита: bash deploy.sh <SHA>' >&2
  exit 2
fi

GIT=(git -c core.hooksPath=/dev/null -c core.fsmonitor=false)
ACTUAL=$("${GIT[@]}" rev-parse --verify HEAD)
if [[ "$ACTUAL" != "$EXPECTED" ]]; then
  echo 'Текущая версия не совпадает с указанной. Деплой остановлен.' >&2
  exit 1
fi
if ! STATUS=$("${GIT[@]}" status --porcelain --untracked-files=no); then
  echo 'Не удалось проверить состояние Git. Деплой остановлен.' >&2
  exit 1
fi
if [[ -n "$STATUS" ]]; then
  echo 'Есть изменения в отслеживаемых файлах. Деплой остановлен.' >&2
  exit 1
fi
if [[ ! -f admin/src/two-factor.ts ]]; then
  echo 'В выбранной версии нет реализации 2FA. Деплой остановлен.' >&2
  exit 1
fi

# Compose раскрывает секреты в своём выводе, поэтому проверяем его только в памяти.
python3 - <<'PY'
import json
import subprocess
import sys

try:
    result = subprocess.run(
        ['docker', 'compose', '--profile', 'admin', 'config', '--format', 'json'],
        stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True, text=True,
    )
    model = json.loads(result.stdout)
    env = model['services']['admin']['environment']
    if env.get('ADMIN_2FA_REQUIRED') != 'true':
        raise ValueError('2FA должна быть включена')
    required = ('ADMIN_TOTP_SECRET', 'ADMIN_RECOVERY_HASHES', 'ADMIN_SESSION_SECRET', 'ADMIN_PASSWORD_HASH')
    if any(not isinstance(env.get(k), str) or not env[k] for k in required):
        raise ValueError('Не заполнены настройки 2FA или пароль администратора')
    if len(env['ADMIN_SESSION_SECRET']) < 32:
        raise ValueError('Секрет сессии слишком короткий')
    if env.get('ADMIN_STORE', 'github') == 'github' and not env.get('GITHUB_TOKEN'):
        raise ValueError('Не задан токен хранилища карточек')
except ValueError as exc:
    print(f'Проверка настроек: {exc}. Деплой остановлен.', file=sys.stderr)
    sys.exit(1)
except Exception:
    print('Не удалось проверить конфигурацию Compose (нужен формат JSON). Деплой остановлен.', file=sys.stderr)
    sys.exit(1)
print('Настройки админки проверены, значения секретов не выводились.')
PY

# Только сервисы сайта; другие контейнеры, тома и образы не удаляются.
docker compose --profile admin build web admin traffic
docker compose --profile admin up -d --no-deps --no-build traffic web forms admin
docker compose --profile admin ps web forms admin traffic
echo "Применён коммит $ACTUAL. Проверьте /healthz, /admin/healthz и вход с 2FA."
