# irk.name

Справочник знаменитых имён Иркутска — людей, связанных с городом: уроженцев, жителей, учёных, писателей, артистов, спортсменов, декабристов, меценатов, градоначальников.

Сайт: <https://irk.name> · Стек: [Astro](https://astro.build) (статический сайт), TypeScript (strict), Content Collections + zod.

## Команды

| Команда | Действие |
| --- | --- |
| `npm install` | установить зависимости |
| `npm run dev` | dev-сервер, <http://localhost:4321> |
| `npm run build` | собрать статический сайт в `dist/` |
| `npm run preview` | предпросмотр собранного сайта |
| `npm run check` | проверка типов и схемы контента (`astro check`) |
| `npm test` | тесты скриптов (`scripts/*.test.mjs`, без сети) |

Нужен Node.js 24+ (как в Docker и GitHub Actions).

## Админка

Редактирование записей через браузер: `https://irk.name/admin` (пароль). Код — `admin/`, настройка — [DEPLOY.md](DEPLOY.md#админка-admin). Локально: `cd admin && npm i && npm run build`, затем запуск с `ADMIN_STORE=fs` (см. `admin/src/config.ts`).

## Как добавить персону

Один файл на персону: `src/content/persons/<slug>.md`, где `slug` — транслит имени (`grigoriy-shelikhov.md`). Схема описана в `src/content.config.ts`, справочники сфер/эпох/типов связи — в `src/lib/taxonomy.ts`. Пример:

```md
---
name: "Имя Фамилия"
birthYear: 1900
deathYear: 1980
spheres: ["pisatel"]        # ключи из taxonomy.ts
era: xx                     # xvii … xxi
summary: "Одна-две строки (до 300 символов)."
connection: ["life"]        # birth | life | work | exile | visit
connectionNote: "Пояснение связи с Иркутском."
places:
  - name: "Иркутск"
    lat: 52.2897
    lon: 104.2806
sources:                    # минимум один источник
  - title: "Название"
    url: "https://…"
status: needs-check         # verified — только после сверки по источникам
archived: true              # необязательно: скрыть с сайта (видно только в админке)
---
Текст биографии (Markdown).
```

## Правила данных

- Только достоверные сведения со ссылками на источники. Не уверены — `status: needs-check`; `verified` ставится только после сверки.
- О современниках — только публичные общеизвестные биографические факты.
- Фото — только со свободной лицензией (Wikimedia Commons и т. п.): заполните `photo` (`key` в бакете, `alt`, автор, лицензия, ссылка на источник). Иначе без фото.

## SEO

`site: 'https://irk.name'`, sitemap (`@astrojs/sitemap`), `robots.txt`, Open Graph, канонические URL, `lang="ru"`, JSON-LD `Person` на странице персоны.

## Хостинг

Российский VPS `141.133.187.90`: Docker + Traefik, домен irk.name, картинки — локальный каталог `media/` через nginx на `cdn.irk.name`. Админка и автодеплой работают. Актуальное состояние — [docs/HOSTING-RU.md](docs/HOSTING-RU.md). Подробности — в [DEPLOY.md](DEPLOY.md); поисковая оптимизация и регистрация в вебмастерских — в [SEO.md](SEO.md).

## TODO

- [ ] Сверить все записи по источникам и перевести в `verified`.
- [ ] Карта мест (Leaflet + OpenStreetMap) — поля `places[].lat/lon` уже в схеме.
- [ ] Фото с Wikimedia Commons (с атрибуцией): манифест `data/commons-photos.json`, скрипт `scripts/fetch-commons.mjs`, порядок — DEPLOY.md, «Фото и гербы».
- [ ] Расширение базы: спортсмены, артисты, градоначальники, меценаты.
- [x] Разместить на российском VPS и подключить DNS/HTTPS.
- [x] Подключить автодеплой GitHub Actions и админку.

Скриншоты: `docs/screenshots/`.

## Юбилейные даты

Страница `/yubilei/` доступна по ссылке «Юбилей» слева от «Предложить персону» в шапке. Она показывает юбилеи года сборки (Asia/Irkutsk) и следующего года, с краткими сведениями и ссылками на карточки. Без проверенных дня и месяца это годовая подборка, а не календарь ближайших недель. Приблизительные и непроверенные сведения отмечены.

`scripts/anniversaries.mjs` готовит редакторский пресс-пакет. Ежемесячный workflow «Юбилеи» сохраняет полный `report.md` в артефакте `anniversaries`, а в issue и сводке Actions размещает короткий `issue.md` (до 20 кандидатов, максимум 12 000 символов). Это исключает прежний сбой лимита тела issue 65 536 символов. Тексты заметок автоматически не публикуются.

```bash
node scripts/anniversaries.mjs --year 2027 --out report.md --issue-out issue.md
```

Автоматический workflow Deploy сейчас приостановлен. PR #74 с проверкой нового SSH-ключа не слит; восстановление автодеплоя требует подтверждения целостности VPS. Публикация кода в GitHub сама по себе не подтверждает обновление сайта на сервере.
