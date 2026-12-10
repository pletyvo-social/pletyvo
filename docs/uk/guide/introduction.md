# Вступ

Плетиво (Pletyvo) — соцмережа, побудована довкола людей і спільнот: профіль зі стіною, на якій можуть писати друзі, пости й групи. Вона **федеративна**: будь-хто може запустити свій сервер (*інстанс*), і інстанси спілкуються між собою та з рештою fediverse через ActivityPub.

Ці сторінки для тих, хто працює з кодом Плетива. Якщо ви хочете запустити власний інстанс, дивіться [Власний сервер](/self-hosting/) (поки англійською).

::: warning Рання розробка
Перша версія бекенду зараз пишеться, а вебзастосунок поки працює на мок-даних. Документація відповідає коду в `main`; щоб побачити документацію конкретного релізу, оберіть його в меню версій.
:::

## Принципи, які формують код

- **Федеративність закладено в основу.** Кожна людина й група — це ActivityPub-*актор* із постійною публічною адресою. Локальні та віддалені актори живуть в одній таблиці, тож решті коду байдуже, на якому сервері людина.
- **Приватність понад усе.** Жодних трекерів, сторонньої телеметрії, CDN чи Google Fonts — ні в застосунках, ні в їхніх залежностях. Журнали дій містять лише ідентифікатори, ніколи не email, імена чи текст постів.
- **Спокій.** Стрічка хронологічна. Немає алгоритму ранжування, який треба налаштовувати.
- **Двомовність.** Кожен рядок, який бачить людина — у вебзастосунку чи в помилці API, — існує англійською та українською.
- **Встановлюваність.** Вебзастосунок — це PWA: він встановлюється на телефони й комп'ютери, а його оболонка працює офлайн.

## Репозиторій

Монорепозиторій на pnpm:

| Шлях | Що це |
| --- | --- |
| `apps/frontend` | Вебзастосунок: React, TypeScript, Vite, React Router, i18next, vite-plugin-pwa |
| `apps/backend` | API та ActivityPub-сервер: NestJS, TypeORM, PostgreSQL, Redis, Fedify |
| `docs` | Цей сайт (VitePress) |
| `.github/workflows` | CI для кожного застосунку та розгортання цієї документації |

## Технології

**Бекенд.** NestJS (лише ESM) з першосторонніми пакетами Nest скрізь, де вони є: `@nestjs/typeorm` з PostgreSQL 18, `@nestjs/authentication` та `@nestjs/authorization`, `@nestjs/config`, `@nestjs/i18n`, `@nestjs/throttler`, `@nestjs/storage` для медіа, `@nestjs/event-emitter`, `@nestjs/schedule` і `@nestjs/swagger`. Вхідні дані скрізь перевіряє Zod. Федерацію (ActivityPub, WebFinger, NodeInfo) обробляє [Fedify](https://fedify.dev), його кеш і черга доставки — у Redis 8. Тести на Vitest.

**Фронтенд.** React 19 і Vite, React Router, i18next з типізованими ключами, кольори лише через CSS-змінні (`--color-*`), шрифти Inter і Comfortaa з власного сервера, vite-plugin-pwa (Workbox) для маніфесту й service worker.

## Як почати

Потрібні Node.js (версія з `.nvmrc`), pnpm (версія з поля `packageManager` у `package.json`; `corepack enable` її встановить) і Docker для Postgres та Redis.

```sh
pnpm install

# вебзастосунок на http://localhost:5173 (поки мок-дані)
pnpm --filter frontend dev

# бекенд на http://localhost:3000
cd apps/backend
cp .env.example .env   # і заповніть порожні значення
pnpm db:up             # Postgres і Redis з compose-dev.yaml
pnpm start:dev

# ця документація (VitePress покаже адресу)
pnpm --filter docs docs:dev
```

## Перевірки перед pull request

| Застосунок | Команди |
| --- | --- |
| Бекенд | `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm test:e2e` (потрібен `pnpm db:up`), і `pnpm openapi` після зміни маршруту |
| Фронтенд | `pnpm lint`, `pnpm typecheck`, `pnpm build` |
| Документація | `pnpm --filter docs docs:build` (падає на битих посиланнях) |

Правила бекенду для контриб'юторів і агентів — у [`apps/backend/AGENTS.md`](https://github.com/pletyvo-social/pletyvo/blob/main/apps/backend/AGENTS.md). Коротко: валідація — Zod, схема змінюється лише через написані вручну міграції, ідентифікатори — UUIDv7, кожна нова змінна середовища документується одразу в трьох місцях, а кожен маршрут API описано через `@ApiRoute()`, тож OpenAPI-файл і guard'и не можуть розійтися.

## Що далі

- [Архітектура модулів](./architecture.md): як бекенд поділено на модулі і як через них проходять запит і федеративний пост.
- [Схема бази даних](./database.md): таблиці, зв'язки між ними і правила, що за ними стоять.
- HTTP API: [`apps/backend/docs/openapi.yaml`](https://github.com/pletyvo-social/pletyvo/blob/main/apps/backend/docs/openapi.yaml).
- Федеративні адреси й ключі: [`apps/backend/docs/urls.md`](https://github.com/pletyvo-social/pletyvo/blob/main/apps/backend/docs/urls.md).
