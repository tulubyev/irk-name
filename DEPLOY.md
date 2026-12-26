# Деплой на VPS (Docker + Traefik)

Сайт — статика (`dist/`), которую отдаёт nginx в контейнере `web` (и админка `admin`, если включена). Контейнеры подключаются к уже работающему Traefik; порты наружу не публикуются. С 12.12.2026 картинки размещены в FirstVDS S3 и доступны через `cdn.irk.name`; локальные копии в `media/` на VPS сохранены. Актуальное состояние и конфигурация — [docs/HOSTING-RU.md](docs/HOSTING-RU.md).

> Секреты админки и деплоя хранятся в `.env` на сервере (права 600) и GitHub Secrets. Каталог `media/` не входит в git и требует отдельного резервного копирования.

## 1. DNS

| Тип | Имя | Значение |
| --- | --- | --- |
| A | `irk.name` | `141.133.187.90` |
| A | `www.irk.name` | `141.133.187.90` |
| A | `cdn.irk.name` | `141.133.187.90` |

`www` автоматически перенаправляется на `irk.name` (на текущем VPS — 308). Сертификаты всех трёх доменов выпускает Traefik через Let’s Encrypt.

## 2. Настройка

```bash
mkdir -p /var/www/irk-name && cd /var/www/irk-name   # путь по конвенции сервера
git clone https://github.com/tulubyev/irk-name.git .
cp .env.example .env
$EDITOR .env
```

Значения по умолчанию уже соответствуют серверу (см. `tulubyev/vps-server-infra`: сеть `traefik-public`, entrypoints `web`/`websecure`, certresolver `letsencrypt`, глобальный редирект http→https). Менять обычно ничего не нужно:

| Переменная | По умолчанию | Что это |
| --- | --- | --- |
| `TRAEFIK_NETWORK` | `traefik-public` | внешняя docker-сеть Traefik (уже есть на VPS) |
| `TRAEFIK_ENTRYPOINT_HTTP` | `web` | entrypoint :80 |
| `TRAEFIK_ENTRYPOINT_HTTPS` | `websecure` | entrypoint :443 |
| `TRAEFIK_CERTRESOLVER` | `letsencrypt` | certresolver Let's Encrypt в конфиге Traefik |
| `SITE_HOST` | `irk.name` | домен сайта |
| `PUBLIC_CDN_URL` | `https://cdn.irk.name` | базовый URL картинок (зашивается при сборке) |

## 3. Запуск

```bash
docker compose up -d --build
docker compose ps          # оба сервиса должны быть healthy
```

## 4. Обновление

```bash
git pull
docker compose up -d --build
```

## 5. Откат

```bash
git log --oneline          # найти последний рабочий коммит
git checkout <commit>
docker compose up -d --build
```

Либо перед обновлением пометьте текущий образ: `docker tag irk-name-web:latest irk-name-web:prev`, а для отката поменяйте `image:` в compose на `irk-name-web:prev` и выполните `docker compose up -d --no-build`.

## Медиа-хранилище FirstVDS S3

12.12.2026 подтверждены доступ к бакету `irk-name` на `https://firsts3.ru`, загрузка 531 WebP-файла (177 портретов в трёх размерах) и HTTPS-ответы 200 для оригинала/миниатюры через `https://cdn.irk.name`. Админка работает с `ADMIN_MEDIA_STORE=s3`.

В `.env` на VPS сохраняйте:

```dotenv
ADMIN_MEDIA_STORE=s3
S3_ENDPOINT=https://firsts3.ru
S3_BUCKET=irk-name
PUBLIC_CDN_URL=https://cdn.irk.name
```

Сохраните уже работающее значение `S3_REGION` из панели FirstVDS, ключи `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY`, `COMPOSE_FILE=docker-compose.yml:compose.media.yaml` и `COMPOSE_PROFILES=admin`. Ключи не печатать, не коммитить и не передавать в чат. Изменения окружения применяются пересозданием только админки:

```bash
cd /var/www/irk-name
docker compose up -d --no-deps --no-build --pull never --force-recreate admin
curl -fsS https://irk.name/admin/healthz
```

`compose.media.yaml` и локальные файлы пока оставлены как резерв. DNS `cdn.irk.name` обслуживает новое хранилище, поэтому контейнер nginx `media` уже не является подтверждением публичной раздачи. Проверяйте сами URL:

```bash
curl -I https://cdn.irk.name/persons/sergey-trubetskoy.webp
curl -I https://cdn.irk.name/persons/sergey-trubetskoy-160.webp
```

Новые фото админка отправляет в S3, Markdown-карточки — в GitHub. Все фото имеют три размера WebP: основной до 1200 px, -640 и -160; хэш в имени новой загрузки меняет URL при замене. Старые файлы сохраняются для отката.

Резервировать отдельно S3/локальные медиа, `.env`, серверный compose-файл, том `admin-auth` и том предложений (последний — только в РФ). GitHub содержит ссылки на фото, а не файлы. Автоматические бэкапы этих данных не подтверждены.

## Фото и гербы

Для автоматического подбора фото используются Wikimedia Commons и свободные лицензии. Снимки из семейных архивов администратор загружает отдельно с указанием автора и условий публикации. Список файлов — `data/commons-photos.json` (`persons`: `slug` → `file` + `alt`; `heraldry`: гербы для шапки). Автор, лицензия и ссылки **не заполняются вручную** — их получает из API Commons скрипт `scripts/fetch-commons.mjs`. Скрипт запускается на сервере (из облачных сред Commons часто недоступен), Node.js 24.

Белый список лицензий: Public domain, PD-*, CC0, CC BY *, CC BY-SA *, Attribution, Free Art License (FAL). Файлы с другой лицензией (NC/ND, GFDL, fair use, без лицензии) скрипт пропускает и печатает списком.

Если на сервере нет Node.js 24 (`node -v`), запустите контейнер; команды обработки выполняйте внутри него из `/app`. Секреты для скачивания фотографий не нужны:

```bash
cd /var/www/irk-name
docker run --rm -it -u "$(id -u):$(id -g)" -e HOME=/tmp -v "$PWD":/app -w /app node:24 bash
```

```bash
# Внутри контейнера рабочая папка — /app; при запуске без Docker — /var/www/irk-name.
npm ci                                        # нужен sharp из devDependencies

# 0. Автопоиск портретов для записей, которых ещё нет в манифесте (Wikidata, свойство «изображение» P18).
#    Надёжная находка — только если это человек и совпадает год рождения (±1). Живые и архивные пропускаются.
node scripts/discover-photos.mjs              # отчёт: data/commons-photos.candidates.json
node scripts/discover-photos.mjs --write      # дописать надёжные находки в data/commons-photos.json
#   «?» в выводе — несколько кандидатов или у записи нет года: проверьте в отчёте и при желании
#   добавьте в манифест вручную.

# 1. Метаданные + скачивание в media/ (persons/<slug>.webp, -640, -160; heraldry/<key>.webp|svg)
node scripts/fetch-commons.mjs --dry-run      # только проверить, что файлы есть и лицензии свободные
node scripts/fetch-commons.mjs                # скачать; повторный запуск пропускает неизменённые файлы
#   --only slug1,slug2 — только эти записи;  --force — перекачать всё

# 2. Проверить lock-файл: автор, лицензия, источник; открыть пару картинок из media/
less data/commons-photos.lock.json
#   «✗ … не найдено» — имя файла в манифесте неверно; «✗ … лицензия» — файл несвободный:
#   поправьте data/commons-photos.json (или удалите запись) и повторите шаг 1.

# 3. Загрузить скачанные фотографии в S3 (ключи берутся только из окружения).
# В контейнер обработки из раздела выше они намеренно не передаются.
# Запускайте upload-media только в настроенном окружении с действующими S3_*:
# node scripts/upload-media.mjs --dir media
curl -I https://cdn.irk.name/persons/sergey-trubetskoy.webp       # 200

# 4. Дописать photo во фронтматтер записей (только по lock-файлу; запись с другим фото не трогается без --force)
node scripts/fetch-commons.mjs --apply
npm run check && git diff --stat

# 5. Просмотрите изменения. Коммит и PR подготовьте с локального компьютера.
# После merge в main GitHub Actions выполнит deploy.sh на сервере.
```

Гербы в шапке не используются: эмблема сайта — бабр из герба Иркутска без щита (`public/emblem/`, `src/components/Babr.astro`), раздел `heraldry` в манифесте пуст. Фото: если файла нет на CDN, блок фото на странице персоны скрывается.

Добавить фото: после пополнения справочника запустите шаг 0 (автопоиск) или допишите `{ "slug", "file": "File:….jpg", "alt" }` в `data/commons-photos.json` вручную, затем шаги 1–5. Живым людям и записям с `archived: true` фото не подбираем.

## CI

`.github/workflows/ci.yml` на каждом PR запускает `npm run check`, `npm run build` и `docker build`. Автодеплой настроен и проверен 14.11.2026: после обновления `main` Actions выполняет сборку и запускает `deploy.sh` по ограниченному SSH-ключу.

## Двухфакторный вход

Подготовлена поддержка пароля + TOTP/одноразового резервного кода. Настройка выполняется по [docs/ADMIN-2FA.md](docs/ADMIN-2FA.md): генерация на доверенном компьютере, отдельный persistent том `admin-auth`, затем явное включение `ADMIN_2FA_REQUIRED=true`. До включения 2FA вход остаётся парольным. Не передавайте секреты в чат и не включайте их в git. После root-компрометации сначала подтвердить целостность VPS; Deploy остаётся выключенным.

## Админка `/admin`

Страница `https://irk.name/admin` с паролем: список всех записей (включая архив), поиск, редактирование, создание новых, перенос в архив и обратно, отметка «проверено». Отдельный контейнер `admin` (код в `admin/`), Traefik направляет туда всё, что начинается с `/admin`.

**Где хранятся данные.** Базы данных нет: источник истины — Markdown-файлы в `src/content/persons/`. Каждое сохранение в админке — коммит в ветку `main` через GitHub API (с проверкой, что запись не изменили параллельно). Перед сохранением запись проверяется той же схемой, что и при сборке сайта, поэтому админка не может «сломать» сборку. История всех правок и откат — в git.

**Архив.** Запись с `archived: true` не публикуется на сайте, но видна в админке. Репозиторий публичный: файлы архивных записей по-прежнему видны на GitHub.

### Включение

1. **Токен GitHub** (только для записи в этот репозиторий): GitHub → Settings → Developer settings → Personal access tokens → *Fine-grained tokens* → Generate. Repository access: *Only select repositories* → `tulubyev/irk-name`. Permissions → Repository → **Contents: Read and write**. Срок действия — на ваше усмотрение (потом обновить в `.env`).
2. **Хэш пароля** (сам пароль нигде не сохраняется; минимум 12 символов):
   ```bash
   cd /var/www/irk-name
   docker compose --profile admin build admin
   docker compose --profile admin run --rm --no-deps admin node hash-password.mjs
   ```
   (или локально, если есть Node.js: `node admin/hash-password.mjs`).
3. В `.env` на сервере (`chmod 600 .env`):
   ```
   COMPOSE_PROFILES=admin
   ADMIN_PASSWORD_HASH=scrypt:16384:8:1:...      # строка из шага 2
   ADMIN_SESSION_SECRET=...                       # openssl rand -hex 32
   GITHUB_TOKEN=github_pat_...                    # из шага 1
   ```
4. `docker compose up -d --build` и откройте `https://irk.name/admin`.

Смена пароля: сгенерируйте новый хэш, замените в `.env`, `docker compose up -d admin` — все открытые сессии завершатся.

### Фото из админки

В редакторе персоны можно загрузить до трёх фото за сохранение (JPEG, PNG, WebP, TIFF, до 25 МБ каждое), выбрать главное, изменить подписи/авторство/лицензию и убрать фото из карточки. Изображения обрабатываются в три WebP-размера (1200, 640, 160 px, без увеличения оригинала), с поворотом по EXIF и хэшем в имени. Удаление из карточки сохраняет файл в хранилище для отката.

На текущем VPS выбран `ADMIN_MEDIA_STORE=s3`: загрузка идёт в FirstVDS S3, просмотр — через `cdn.irk.name`. Карточки остаются в GitHub. Ключи и параметры берутся из действующих `S3_*` в `.env`.

После изменения настроек пересоздайте только admin командой из раздела «Медиа-хранилище FirstVDS S3». Затем проверьте новую загрузку в редакторе и публичный URL изображения; healthz не проверяет права записи в S3.

Режим `fs` сохранён как резерв для независимой локальной установки: `./media:/data/media`, каталог должен быть доступен пользователю node контейнера, а nginx должен читать его read-only. Смена s3/fs не переносит файлы автоматически. На текущем сервере не переключайте обратно в fs без отдельного плана миграции.

### Автодеплой (чтобы правки из админки сами попадали на сайт)

Без автодеплоя правки из админки сохраняются в репозиторий, а на сайт попадают после `bash deploy.sh` на сервере. С автодеплоем это делает GitHub Actions (`.github/workflows/deploy.yml`) после каждого обновления `main`: сначала проверка и сборка, затем вход на сервер по SSH-ключу, который может выполнить только `deploy.sh` (так же устроен деплой forestwatch).

1. На сервере создайте ключ и разрешите ему только деплой:
   ```bash
   ssh-keygen -t ed25519 -N '' -C 'github-actions-deploy@irk-name' -f ~/irk-name-deploy
   echo "command=\"cd /var/www/irk-name && bash deploy.sh\",no-pty,no-port-forwarding,no-agent-forwarding,no-X11-forwarding $(cat ~/irk-name-deploy.pub)" >> ~/.ssh/authorized_keys
   ssh-keyscan -t ed25519 141.133.187.90
   ```
   Пользователь должен иметь право на `docker compose` (группа `docker`) и на `git` в `/var/www/irk-name`.
2. В GitHub → репозиторий → Settings → Secrets and variables → Actions добавьте секреты:
   `DEPLOY_SSH_KEY` (содержимое `~/irk-name-deploy`), `DEPLOY_HOST` (`141.133.187.90`), `DEPLOY_USER` (пользователь на сервере), `DEPLOY_KNOWN_HOSTS` (вывод `ssh-keyscan`).
3. Удалите приватный ключ с сервера: `rm ~/irk-name-deploy`.

Пока секреты не заданы, шаг деплоя в Actions просто пропускается. Отозвать доступ: удалить строку из `authorized_keys` и секрет `DEPLOY_SSH_KEY`.

## Форма «Предложить персону» (`/api/suggest`)

Сервис `forms` запускается вместе с сайтом (`docker compose up -d --build`), секретов не требует. Traefik направляет `irk.name/api/suggest` в этот контейнер (приоритет 100), всё остальное — в `web`.

- Предложения сохраняются JSON-файлами в docker-томе `irk-name_suggestions` **только на этом сервере** — не в git, не во внешних сервисах (требование хранения персональных данных в РФ).
- Читать и удалять — в админке: `/admin/predlozheniya` (нужен профиль `admin`, том подключён и к нему).
- Срок хранения — 1 год (как в политике): старые файлы удаляются автоматически раз в сутки. Рассмотренные предложения удаляйте вручную сразу.
- Защита: проверка Origin, ловушка для ботов, минимальное время заполнения, не более 10 отправок в час с IP (IP не сохраняется), лимит 16 КБ на запрос, обязательное согласие на обработку ПД (в записи фиксируется редакция политики).
- Резервные копии: том в бэкап репозитория не попадает. Если нужен бэкап — только на носитель в РФ, например: `docker run --rm -v irk-name_suggestions:/d -v "$PWD":/b alpine tar czf /b/suggestions.tgz -C /d .`
- Никогда не пересылайте содержимое предложений во внешние сервисы и чаты.

### Встроенная статистика страниц

Сервис `traffic` запускается вместе с сайтом и не публикует порт наружу. `web` отправляет в него зеркальные запросы к публичным маршрутам; форма, админка, CDN и ресурсы `/_astro/` исключены. На FirstVDS по умолчанию используются базы `/var/lib/irk-name/geoip/GeoLite2-City.mmdb` и `GeoLite2-ASN.mmdb`; при ином расположении задайте `TRAFFIC_GEOIP_DIR` в `.env`. После обновления баз перезапустите `traffic`. При отсутствии баз подсчёт продолжается с неопределённой географией.

Сводка находится в `/admin/traffic` после входа администратора. SQLite и ключ псевдонимизации находятся в томе `traffic-data`. Подробные записи с IP, URL с параметрами, Referer и User-Agent хранятся до 7 дней (до 50 000 записей в сутки); суточные сводки и метки IP — до 30 дней. Файл базы создаётся с правами 600; доступ к тому и резервным копиям следует строго ограничить. Удаление выполняется при обработке запросов и в периодическом цикле работающего сервиса. Срок хранения копий и резервных архивов администратор контролирует отдельно. DNS-проверка поисковых роботов выполняется через настроенный резолвер сервера. Это приблизительная статистика запросов, не точное число людей; очередь ограничена и возможна потеря записей при перегрузке или перезапуске.

`traffic/report.py` и `traffic/collector.py` закреплены по коммиту `1f7650dfe7e6f08b3ba7a1438adc721d1ce699af` репозитория `tulubyev/tulubyev-tools`; их обновляют осознанно и с тестированием. Компонент не получает доступ к Docker-сокету или журналам других проектов. Входящие заголовки IP поступают через Traefik: модуль использует последнюю запись `X-Forwarded-For`, добавленную Traefik; при наличии внешнего прокси это может быть адрес прокси. Сервис не блокирует запросы.
