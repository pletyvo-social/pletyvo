# Схема бази даних

Плетиво зберігає все, що пишуть люди, у PostgreSQL 18. Redis тримає лише кеш Fedify і його чергу активностей, що чекають доставки на інші сервери. Втрата Redis не забирає жодного рядка, але забирає доставки, які ще чекали: ті сервери вже не отримають змін і видалень, що мали до них дійти.

Схему визначають написані вручну міграції в [`apps/backend/src/database/migrations`](https://github.com/pletyvo-social/pletyvo/tree/main/apps/backend/src/database/migrations), і сутності TypeORM мають їм точно відповідати. Ця сторінка пояснює задум; коли вона розходиться з міграцією, правильна міграція.

## Правила для кожної таблиці

- **Ідентифікатори — UUIDv7**, їх генерує застосунок через `newId()` (`src/common/ids.ts`). Вони впорядковані за часом, тож `ORDER BY id DESC` — це спершу нові, а id годиться як курсор сторінки.
- **Час — `timestamptz`.**
- **Переліки — `text` з `CHECK`**, а не enum'и Postgres, тож нове значення — це одна міграція, що замінює обмеження.
- **Обмеження мають явні імена** (`posts_wall_actor_id_fkey`, `users_email_check`), щоб помилки й міграції легко читалися.
- **Один виняток: схема `nest_outbox`.** Вона належить пакету `@nestjs/outbox`, її створює міграція `FederationOutbox1797200000000` за SQL пакета (з іменованими, як вище, обмеженнями). Вона зберігає формат пакета: `text`-ідентифікатори й час як `bigint` у мілісекундах епохи. Жодна сутність не відповідає її чотирьом таблицям (`messages`, `dead_letters`, `inbox`, `migrations`), і діаграми нижче їх не показують.
- **Схема змінюється лише міграціями.** `synchronize` вимкнено. Кожна міграція має чисто відкочуватися: тести запускають усі, відкочують усі і запускають знову, а `migration:generate --dr` не має знаходити розбіжностей.

## Модель акторів

Центральна таблиця — `actors`. Кожна людина й кожна група, **на цьому сервері чи на іншому**, — це рядок у ній:

- у локального актора `domain = NULL`, а `username` відповідає правилам локальних імен (`^[a-z0-9_]{3,30}$`);
- у віддаленого — `domain` його сервера, як його дізналася федерація;
- `uri` — постійний ActivityPub-ідентифікатор актора, унікальний у всьому fediverse.

Пости, підписки, членство і медіа посилаються на акторів, а не на користувачів. Тож пост на стіні від людини з іншого сервера чи група з учасником деінде не потребують окремої обробки. Рядок у `users` є лише в тих, хто входить саме тут: він тримає email і пароль та вказує на свого актора-людину.

Люди й групи на сервері мають спільний простір імен (`actors_username_domain_key`, без урахування регістру), тож `/walls/:name` і `@name@domain` знаходять і тих, і тих.

## Діаграми

Кожна таблиця з колонками, ключами і зовнішніми ключами між таблицями, розбито на чотири діаграми за темою. `PK` — первинний ключ, `FK` — зовнішній ключ, `UK` — унікальна колонка; пунктир — зв'язок за значенням без зовнішнього ключа. На останніх трьох діаграмах `actors` показано лише з головними колонками, а `media` на другій — лише з ключем.

### Актори й облікові записи

```mermaid
erDiagram
  actors ||--o{ actor_keys : "actor_id"
  actors ||--o| users : "actor_id"
  users ||--o{ refresh_tokens : "user_id"
  refresh_tokens }o..o| refresh_token_family_revocations : "family_id"
  actors {
    uuid id PK
    text type "person | group"
    text username
    text domain "NULL = local"
    text uri UK
    text inbox_url
    text shared_inbox_url
    text display_name
    text summary
    boolean verified "local people"
    text public_key_pem "remote actors"
    timestamptz created_at
    timestamptz updated_at
  }
  actor_keys {
    uuid actor_id PK, FK
    text algorithm PK "rsa | ed25519"
    text public_key_pem
    text private_key_pem
    timestamptz created_at
  }
  users {
    uuid id PK
    uuid actor_id FK, UK
    text email UK
    text password_hash
    timestamptz email_verified_at
    text locale "en | uk"
    timestamptz created_at
    timestamptz disabled_at
  }
  refresh_tokens {
    bigint id PK
    text token_hash UK "SHA-256"
    text family_id
    uuid user_id FK
    timestamptz created_at
    timestamptz expires_at
    timestamptz family_expires_at
    timestamptz used_at
    jsonb claims
  }
  refresh_token_family_revocations {
    bigint id PK
    text family_id UK
    timestamptz family_expires_at
  }
```

### Профілі

```mermaid
erDiagram
  actors ||--o| profiles : "actor_id"
  actors ||--o| profile_appearance : "actor_id"
  actors ||--o| profile_settings : "actor_id"
  media |o--o{ profile_appearance : "avatar_media_id, cover_media_id"
  actors {
    uuid id PK
    text type
    text username
    text domain
  }
  profiles {
    uuid actor_id PK, FK
    jsonb links "up to 4"
    text location
    text music "up to 500"
    text quote "up to 300"
    date birth_date
    text birth_date_visibility "only_me | signed_in | everyone"
    timestamptz updated_at
  }
  profile_appearance {
    uuid actor_id PK, FK
    text accent "sand | oak | grey_wood | beige"
    text cover_pattern "weave | stripes | none"
    uuid avatar_media_id FK
    uuid cover_media_id FK
    jsonb layout
    timestamptz updated_at
  }
  profile_settings {
    uuid actor_id PK, FK
    text profile_visibility "everyone | signed_in"
    text wall_policy "owner_only | signed_in | nobody_else"
    timestamptz updated_at
  }
  media {
    uuid id PK
  }
```

### Пости й медіа

```mermaid
erDiagram
  actors ||--o{ posts : "author_actor_id"
  actors ||--o{ posts : "wall_actor_id"
  posts |o--o{ posts : "reply_to_post_id"
  posts ||--o{ post_media : "post_id"
  media ||--o{ post_media : "media_id"
  actors ||--o{ media : "owner_actor_id"
  actors {
    uuid id PK
    text type
    text username
    text domain
  }
  posts {
    uuid id PK "UUIDv7"
    text uri UK
    uuid author_actor_id FK
    uuid wall_actor_id FK
    text content_source
    text content_html
    text visibility "public | followers | wall_only"
    uuid reply_to_post_id FK
    timestamptz created_at
    timestamptz edited_at
    timestamptz deleted_at
  }
  post_media {
    uuid post_id PK, FK
    smallint position PK "0-9"
    uuid media_id FK
  }
  media {
    uuid id PK
    uuid owner_actor_id FK
    text kind "avatar | cover | post_image"
    text mime
    integer width
    integer height
    integer size
    text blurhash
    text alt_text
    text storage_key "ours, or"
    text remote_url "another server's"
    timestamptz created_at
  }
```

### Фотоальбоми

```mermaid
erDiagram
  actors ||--o{ photo_albums : "owner_actor_id"
  photo_albums ||--o{ album_photos : "album_id"
  media ||--o| album_photos : "media_id"
  media |o--o{ photo_albums : "cover_media_id"
  photo_albums {
    uuid id PK "UUIDv7"
    uuid owner_actor_id FK
    text title "до 100"
    text description "до 500"
    uuid cover_media_id FK
    timestamptz created_at
    timestamptz updated_at
  }
  album_photos {
    uuid media_id PK, FK
    uuid album_id FK
    text caption "до 500"
    timestamptz added_at
  }
```

### Групи й підписки

```mermaid
erDiagram
  actors ||--o| groups : "actor_id"
  actors |o--o{ groups : "created_by_actor_id"
  groups ||--o{ group_members : "group_actor_id"
  actors ||--o{ group_members : "member_actor_id"
  actors ||--o{ follows : "follower_actor_id"
  actors ||--o{ follows : "followed_actor_id"
  actors {
    uuid id PK
    text type
    text username
    text domain
  }
  groups {
    uuid actor_id PK, FK
    text_array topics "up to 5"
    text join_policy "open | request | invite"
    text post_policy "members | admins"
    uuid created_by_actor_id FK
    timestamptz updated_at
  }
  group_members {
    uuid id PK
    uuid group_actor_id FK
    uuid member_actor_id FK
    text role "member | moderator | admin | owner"
    text status "active | pending | invited | banned"
    timestamptz joined_at
    timestamptz created_at
    timestamptz updated_at
  }
  follows {
    uuid id PK
    uuid follower_actor_id FK
    uuid followed_actor_id FK
    text status "pending | accepted"
    text uri "the Follow activity"
    timestamptz created_at
    timestamptz updated_at
  }
```

## Таблиці

### `actors` і `actor_keys`

| Колонка | Примітки |
| --- | --- |
| `type` | `person` або `group` |
| `username`, `domain` | У локальних `domain` — `NULL`. Унікальні в межах сервера, без урахування регістру |
| `uri`, `inbox_url`, `shared_inbox_url` | ActivityPub id та inbox'и; для локальних акторів їх будує `InstanceUrls`, і вони ніколи не змінюються |
| `display_name`, `summary` | Показуване ім'я і біо (для групи — назва й опис) |
| `verified` | Локальна людина, яку підтвердила адміністрація цього сервера: галочка біля імені. Ставиться вручну ([Обслуговування](/self-hosting/operations#verifying-people)); для груп і віддалених акторів база її не дозволяє |
| `public_key_pem` | Ключ віддаленого актора, як його востаннє отримано |

`actor_keys` тримає дві пари ключів локального актора, `rsa` (HTTP Signatures) і `ed25519` (Object Integrity Proofs), з ключем `(actor_id, algorithm)`. Fedify нумерує ключі за позицією, тож RSA-пара лишається першою. Їхні публічні id — у [`docs/urls.md`](https://github.com/pletyvo-social/pletyvo/blob/main/apps/backend/docs/urls.md#keys).

### `users` і `refresh_tokens`

`users` — локальний обліковий запис: `email` (у нижньому регістрі, унікальний), `password_hash`, `locale` (`en` або `uk`), `email_verified_at` і `disabled_at`. `actor_id` унікальний — один запис на актора-людину, — і актора не можна видалити, поки запис існує (`ON DELETE RESTRICT`).

`refresh_tokens` зберігає лише хеш кожного refresh-токена. Токени одного входу мають спільний `family_id`; кожне оновлення позначає старий токен `used_at` і видає новий. Токен, використаний двічі, означає витік, тож відкликається вся родина (`refresh_token_family_revocations`). `expires_at` обмежує один токен (типово 7 днів), `family_expires_at` — увесь вхід (30 днів). Прострочені рядки видаляє запланована задача.

### `profiles`, `profile_appearance`, `profile_settings`

Три таблиці один-до-одного з ключем `actor_id`, розділені за тим, хто їх читає і як часто вони змінюються:

| Таблиця | Що тримає |
| --- | --- |
| `profiles` | `links` (до 4, JSON-масив), `location`, `music` (до 500 символів) і `quote` (до 300), `birth_date` і окрему `birth_date_visibility` (`only_me`, `signed_in`, `everyone`) |
| `profile_appearance` | `accent` (`sand`, `oak`, `grey_wood`, `beige`), `cover_pattern` (`weave`, `stripes`, `none`), `avatar_media_id`, `cover_media_id`, `layout` (блоки сторінки по порядку: `about`, `links`, `groups`, `music`, `quote`, `wall`; пропущені `music` чи `quote` бачить лише власник). Групи теж мають рядок |
| `profile_settings` | `profile_visibility` (`everyone`, `signed_in`) і `wall_policy` — хто може писати на стіні (`owner_only`, `signed_in`, `nobody_else`) |

### `posts` і `post_media`

| Колонка | Примітки |
| --- | --- |
| `id`, `uri` | UUIDv7 і постійна федеративна адреса `{INSTANCE_URL}/posts/{id}` |
| `author_actor_id` | Хто написав |
| `wall_actor_id` | На чиїй стіні: власній автора, іншої людини чи групи |
| `content_source`, `content_html` | Текст, як його написали, і безпечний HTML із нього (усе екрановано, лише http(s)-посилання) |
| `visibility` | `public`, `followers` або `wall_only` |
| `reply_to_post_id` | Для коментарів, згодом |
| `edited_at`, `deleted_at` | Видалення стирає текст і медіа, але лишає рядок, щоб федеративний id міг відповісти, що поста більше немає |

Індекс стіни — `(wall_actor_id, id DESC) WHERE deleted_at IS NULL`: сторінка стіни — це `WHERE wall_actor_id = ? AND id < :cursor ORDER BY id DESC`, і вона не зсувається, коли з'являються нові пости.

Хто може читати пост, вирішується в одному місці для запитів — `whereVisible()` у `src/posts/post-visibility.ts` — і в `PostPolicy` для окремого поста.

`post_media` прикріплює до поста до 10 зображень, по порядку (`position` від 0 до 9).

### `photo_albums` і `album_photos`

Людина тримає до 100 альбомів, по 200 фото в кожному. `photo_albums` має назву `title` (до 100 символів), необов'язковий опис `description` (до 500) і необов'язкову обкладинку `cover_media_id`; коли обкладинку не вибрано, її заступає найновіше фото. `album_photos` кладе одне зображення (`media` виду `post_image`) в один альбом, з необов'язковим підписом `caption` (до 500) і часом `added_at`, за яким альбом упорядковано. Зображення буває щонайбільше в одному альбомі, а вже прикріплене до поста додати не можна.

Коли фото прибрати з альбому або видалити альбом, зображення ніде не лишається прикріпленим, і його видаляє запланована задача. Лічильник фото в профілі — це фото з альбомів плюс зображення в його власних постах на його стіні, які глядач може бачити.

### `groups` і `group_members`

Група — це актор типу `group`: її slug, назва й опис лишаються в `actors`, оформлення — у `profile_appearance`. Рядок `groups` додає `topics` (до 5, з GIN-індексом для пошуку), `join_policy` (`open`, `request`, `invite`), `post_policy` (`members`, `admins`) і `created_by_actor_id`.

`group_members` має один рядок на актора й групу з `role` (`member`, `moderator`, `admin`, `owner`) і `status` (`active`, `pending`, `invited`, `banned`). Роль вища за `member` буває лише в активних учасників, і кожен активний учасник має `joined_at`.

### `media`

Один рядок на завантажене чи віддалене зображення: `owner_actor_id`, `kind` (`avatar`, `cover`, `post_image`), `mime`, `width`, `height`, `size`, `blurhash` і `alt_text`. Заповнено рівно одне з двох: `storage_key` (файл у нас) або `remote_url` (зображення на іншому сервері). Завантаження, яких не використано ні в пості, ні в профілі, ні в альбомі, видаляє запланована задача.

### `follows`

Хто на кого підписаний, між будь-якими двома акторами, локальними чи віддаленими: `status` — `pending` або `accepted`, а `uri` — id активності `Follow`, щоб `Undo` міг її знайти. Підписатися на себе не можна.

## Міграції

| Міграція | Що додає |
| --- | --- |
| `Init` | `actors`, `actor_keys` |
| `Users` | `users` |
| `RefreshTokens` | `refresh_tokens`, `refresh_token_family_revocations` |
| `Profiles` | `profiles`, `profile_appearance`, `profile_settings` |
| `Posts` | `posts`, `post_media`; політику стіни `nobody_else` |
| `Groups` | `groups`, `group_members` |
| `Media` | `media` і зовнішні ключі до неї з `post_media` та `profile_appearance` |
| `Follows` | `follows` |
| `PhotoAlbums` | `photo_albums`, `album_photos` |

Щоб змінити схему, напишіть нову міграцію вручну в `src/database/migrations/` (SQL з явними іменами обмежень), оновіть сутності й перевірте:

```sh
pnpm migration:run
pnpm migration:revert
pnpm migration:run
pnpm build && pnpm typeorm migration:generate src/database/migrations/x --dr   # не має знайти змін
```

У розробці застосунок застосовує нові міграції під час запуску. У продакшені вони виконуються як крок релізу (`DB_RUN_MIGRATIONS=false` і сервіс `migrate` у `deploy/compose.yaml`).
