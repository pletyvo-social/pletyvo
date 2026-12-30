# Вступ

Плетиво (Pletyvo) — соцмережа, побудована довкола людей і спільнот: профіль зі стіною, на якій можуть писати друзі, пости й групи. Вона **федеративна**: будь-хто може запустити свій сервер (*інстанс*), і інстанси спілкуються між собою та з рештою fediverse через ActivityPub.

Ці сторінки для тих, хто працює з кодом Плетива. Якщо ви хочете запустити власний інстанс, дивіться [Власний сервер](/self-hosting/) (поки англійською).

::: warning Рання розробка
Плетиво в активній розробці. Публічні сервери вже працюють: дивіться [список](https://pletyvo.social/servers). Документація публікується з кожним релізом і описує найновіший; інший реліз можна обрати в меню версій.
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
| `apps/backend` | API та ActivityPub-сервер: NestJS, TypeORM, PostgreSQL, Redis, BullMQ, Fedify |
| `apps/mobile` | Застосунок для iPhone і Android (React Native, Expo), у розробці |
| `apps/push-relay` | Невеликий сервіс на Node, який передає сповіщення застосунку на iPhone; його тримає лише видавець застосунку ([Push-сповіщення](./architecture#push-сповіщення)) |
| `packages/core` | `@pletyvo/core`, логіка вебзастосунку без його сторінок: дані сервера, власний стан застосунку, зашифровані повідомлення на пристрої |
| `packages/api-client` | `@pletyvo/api-client`, клієнт API: запити, сесія, надсилання файлів, потік подій |
| `packages/types` | `@pletyvo/types`, те, що надсилає й приймає API |
| `packages/i18n` | `@pletyvo/i18n`, тексти інтерфейсу англійською та українською |
| `packages/e2ee` | `@pletyvo/e2ee`, шифрування приватних повідомлень, працює лише на пристрої; бекенд використовує його у своїх тестах |
| `docs` | Цей сайт (VitePress) |
| `.github/workflows` | CI для кожного застосунку та розгортання цієї документації |

## Технології

**Бекенд.** NestJS (лише ESM) з першосторонніми пакетами Nest скрізь, де вони є: `@nestjs/typeorm` з PostgreSQL 18, `@nestjs/authentication` та `@nestjs/authorization`, `@nestjs/config`, `@nestjs/i18n`, `@nestjs/throttler`, `@nestjs/storage` для медіа, `@nestjs/mail`, `@nestjs/event-emitter`, `@nestjs/schedule`, `@nestjs/bullmq` для Web Push, листів і копій зображень з інших серверів, `@nestjs/outbox` для того, що надсилається іншим серверам, `@nestjs/terminus` і `@nestjs/swagger`. Вхідні дані скрізь перевіряє Zod. Федерацію (ActivityPub, WebFinger, NodeInfo) обробляє [Fedify](https://fedify.dev), його кеш і черга доставки — у Redis 8. Тести на Vitest.

**Фронтенд.** React 19 і Vite, React Router, TanStack Query для даних сервера й Zustand для власного стану застосунку ([Що спільного в застосунків](./architecture#що-спільного-в-застосунків)), i18next з типізованими ключами, кольори лише через CSS-змінні (`--color-*`), шрифти Inter і Comfortaa з власного сервера, vite-plugin-pwa (Workbox) для маніфесту й service worker. Модульні тести на Vitest у jsdom.

**Шифрування.** Приватні повідомлення шифруються й розшифровуються на пристрої, ніколи на сервері: `packages/e2ee` містить постквантові гібриди (ML-KEM-768 з X25519, Ed25519 з ML-DSA-65) і AES-256-GCM, на основі [noble](https://paulmillr.com/noble/). Його формати байтів закріплено тестовими векторами. Від чого воно захищає — у [Зашифрованих повідомленнях](./encrypted-messages.md).

## Як почати

Потрібні Node.js (версія з `.nvmrc`), pnpm (версія з поля `packageManager` у `package.json`; `corepack enable` її встановить) і Docker для Postgres, Redis і Mailpit.

```sh
pnpm install

# вебзастосунок на http://localhost:5173
pnpm --filter frontend dev

# бекенд на http://localhost:3000
cd apps/backend
cp .env.example .env   # і задайте JWT_ACCESS_KEY: openssl rand -base64 32
pnpm db:up             # Postgres, Redis і Mailpit з compose-dev.yaml
pnpm start:dev

# ця документація (VitePress покаже адресу)
pnpm --filter docs docs:dev
```

Обов'язково задати лише `JWT_ACCESS_KEY`. Інші порожні значення лишіть порожніми: hCaptcha і Web Push вмикаються, щойно задано їхні ключі, і тоді потребують справжніх, інакше не працюватимуть вхід і запуск. Mailpit зберігає кожен лист, який надсилає бекенд, і показує його на `http://localhost:8025`. Як запустити два сервери, що федеруються між собою, — у [Двох серверах для розробки](./federation-dev.md).

## Перевірки перед pull request

Команди кожного рядка запускайте в його теці.

| Тека | Команди |
| --- | --- |
| `apps/backend` | `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm test:e2e` (потрібен `pnpm db:up`), і `pnpm openapi` після зміни маршруту |
| `apps/frontend` | `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build` |
| Кожна тека в `packages` | `pnpm lint`, `pnpm typecheck`, `pnpm test` (`types` не має тестів; тести `e2ee` перевіряють і збережені вектори) |
| Корінь репозиторію | `pnpm --filter docs docs:build` для цієї документації (падає на битих посиланнях) |

Правила бекенду для контриб'юторів і агентів — у [`apps/backend/AGENTS.md`](https://github.com/pletyvo-social/pletyvo/blob/main/apps/backend/AGENTS.md). Коротко: валідація — Zod, схема змінюється лише через написані вручну міграції, ідентифікатори — UUIDv7, кожна нова змінна середовища документується одразу в трьох місцях, а кожен маршрут API описано через `@ApiRoute()`, тож OpenAPI-файл і guard'и не можуть розійтися.

## Що далі

- [Архітектура модулів](./architecture.md): як бекенд поділено на модулі і як через них проходять запит і федеративний пост.
- [Схема бази даних](./database.md): таблиці, зв'язки між ними і правила, що за ними стоять.
- [Як спілкуються два сервери](./federation.md): що сервери кажуть один одному, коли люди стають друзями, пишуть пости, ставлять вподобання й коментують.
- [Зашифровані повідомлення](./encrypted-messages.md): від чого захищає шифрування приватних повідомлень, а від чого ні.
- HTTP API: [`apps/backend/docs/openapi.yaml`](https://github.com/pletyvo-social/pletyvo/blob/main/apps/backend/docs/openapi.yaml).
- Федеративні адреси й ключі: [`apps/backend/docs/urls.md`](https://github.com/pletyvo-social/pletyvo/blob/main/apps/backend/docs/urls.md).
