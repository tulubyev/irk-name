# CLAUDE.md — irk.name

Справочник знаменитых людей Иркутска

## Где что лежит

| | |
|---|---|
| GitHub | https://github.com/tulubyev/irk-name |
| Локально | `~/Dropbox/DEV/irk-name` |
| VPS | `/var/www/irk-name` (141.133.187.90) |
| Прод | irk.name |
| Стек | Astro SSG |

## Как ведётся работа

Проект подключён к общей доске **DEV Control** (реестр — `tulubyev/dev-control`).

- Работа идёт по issues этого репозитория. Перед началом проверь, есть ли задача:
  `gh issue list --label agent:claude` — задачи, назначенные Claude.
- Каждая задача делается в отдельной ветке (`feat/<номер>-кратко`, `fix/<номер>-кратко`)
  и завершается PR с `Closes #<номер>` в описании — тогда карточка на доске сама
  уйдёт в Done после merge.
- Если задача заблокирована (нужен ответ, доступ, решение) — комментарий в issue
  с вопросом и метка `blocked`, не гадать.
- В PR: что сделано, как проверено, что осталось.
- Секреты только в `.env` (в git не попадают), в `.env.example` — имена переменных.

## Команды

`npm ci`, `npm run check`, `npm test`, `npm run build`.

Прод: [docs/HOSTING-RU.md](docs/HOSTING-RU.md). Сайт, админка, форма и медиа — Docker + Traefik. Deploy приостановлен после инцидента; PR #74 с ротацией ключа ещё не слит. Не включать без подтверждения целостности VPS. `.env`, `media/` и серверный `compose.media.yaml` сохранять; фото загружаются в FirstVDS S3 (ADMIN_MEDIA_STORE=s3), локальные копии сохранены. 2FA — docs/ADMIN-2FA.md.
