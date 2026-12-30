# Схема бази даних

Плетиво зберігає все, що пишуть люди, у PostgreSQL 18. Redis тримає лише кеш Fedify і його чергу активностей, що чекають доставки на інші сервери. Втрата Redis не забирає жодного рядка, але забирає доставки, які ще чекали: ті сервери вже не отримають змін і видалень, що мали до них дійти.

Схему визначають написані вручну міграції в [`apps/backend/src/database/migrations`](https://github.com/pletyvo-social/pletyvo/tree/main/apps/backend/src/database/migrations), і сутності TypeORM мають їм точно відповідати. Ця сторінка пояснює задум; коли вона розходиться з міграцією, правильна міграція.

## Правила для кожної таблиці

- **Ідентифікатори — UUIDv7**, їх генерує база даних (`DEFAULT uuidv7()`) або застосунок через `newId()` (`src/common/ids.ts`), коли id потрібен до INSERT. Вони впорядковані за часом, тож `ORDER BY id DESC` — це спершу нові, а id годиться як курсор сторінки.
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

Кожна таблиця з колонками, ключами і зовнішніми ключами між таблицями, розбито на діаграми за темою. `PK` — первинний ключ, `FK` — зовнішній ключ, `UK` — унікальна колонка; пунктир — зв'язок за значенням без зовнішнього ключа. На всіх діаграмах, крім першої, `actors` показано лише з головними колонками, а `media` на другій — лише з ключем.

### Актори й облікові записи

```mermaid
erDiagram
  actors ||--o{ actor_keys : "actor_id"
  actors ||--o| users : "actor_id"
  users ||--o{ refresh_tokens : "user_id"
  refresh_tokens }o..o| refresh_token_family_revocations : "family_id"
  actors ||--o{ moderation_actions : "target_actor_id, moderator_actor_id"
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
    text icon_url "remote actors"
    text image_url "remote actors"
    timestamptz document_read_at "remote actors"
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
    timestamptz disabled_at "блокування без терміну"
    text role "user | admin"
    timestamptz blocked_until
    text block_reason
    integer session_generation
  }
  refresh_tokens {
    bigint id PK
    text token_hash UK "SHA-256"
    text client "web, app"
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
  moderation_actions {
    uuid id PK
    text action "block | unblock | ban | unban | verify | unverify"
    uuid target_actor_id FK
    uuid moderator_actor_id FK "NULL, коли актора немає"
    text reason "block"
    timestamptz ends_at "block"
    timestamptz created_at
  }
  blocked_domains {
    uuid id PK
    text domain UK "ru, someserver.ru, xn--p1ai, ::1"
    timestamptz created_at
  }
  instance_settings {
    boolean singleton PK "завжди true: один рядок"
    text_array rules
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
    text avatar_source "remote actors"
    uuid cover_media_id FK
    text cover_source "remote actors"
    jsonb layout
    timestamptz updated_at
  }
  profile_settings {
    uuid actor_id PK, FK
    text profile_visibility "everyone | signed_in | friends"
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
  users ||--o{ pending_posts : "user_id"
  users ||--o{ published_drafts : "user_id"
  posts ||--o{ post_reactions : "post_id"
  actors ||--o{ post_reactions : "actor_id"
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
    uuid reply_to_comment_id FK
    text forgotten_source
    timestamptz created_at
    timestamptz edited_at
    timestamptz deleted_at
  }
  pending_posts {
    uuid id PK
    uuid user_id FK
    uuid draft_id UK "один на людину"
    text wall
    jsonb input "поля допису"
    jsonb files "шляхи в to_process/"
    smallint attempts
    timestamptz sent_at
    timestamptz created_at
  }
  published_drafts {
    uuid user_id PK, FK
    uuid draft_id PK
    uuid pending_id
    text wall
    timestamptz created_at
  }
  post_media {
    uuid post_id PK, FK
    smallint position PK "0-9"
    uuid media_id FK
  }
  media {
    uuid id PK
    uuid owner_actor_id FK
    text kind "avatar | cover | post_image | sticker | post_video"
    text mime
    integer width
    integer height
    bigint size
    integer duration_ms
    text blurhash
    text alt_text
    text storage_key "ours, or"
    text remote_url "another server's"
    timestamptz created_at
  }
  post_reactions {
    uuid post_id PK, FK "a comment"
    uuid actor_id PK, FK
    text emoji "one RGI emoji"
    text uri UK "EmojiReact id"
    timestamptz created_at
  }
```

### Наліпки

`sticker_packs.owner_actor_id` вказує на людину або групу. `stickers` задає порядок, підписи й посилання на файли в `media`. `sticker_collections` зберігає порядок доданих паків для кожної людини. Наліпка, надіслана з іншого сервера чи на нього, — це копія зображення (`posts.sticker_media_id`). Видимість перевіряється під час відкриття, додавання й надсилання. Зміна видимості, `removed_at` та `deleted_at` не приховують надіслані наліпки. Остаточне видалення адміністратором очищує `posts.sticker_id` у дописах і коментарях та видаляє файли.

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
    uuid source_id "інші сервери: його id там"
    text cover_source "інші сервери"
    timestamptz created_at
    timestamptz updated_at
  }
  album_photos {
    uuid media_id PK, FK
    uuid album_id FK
    uuid source_id "інші сервери: його зображення там"
    text caption "до 500"
    timestamptz added_at
  }
```

### Групи й підписки

```mermaid
erDiagram
  actors ||--o| groups : "actor_id"
  actors |o--o{ groups : "created_by_actor_id"
  actors ||--o{ group_members : "group_actor_id, member_actor_id"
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
    uuid origin_id "its id on the group's server"
    text origin_role "its role on the group's server"
    int revision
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

### Зашифровані повідомлення

Приватні повідомлення шифруються на пристроях людей, тож у цих таблицях немає нічого, що сервер міг би прочитати: відкриті ключі, запечатані секрети, шифротекст і те, хто з ким розмовляє ([що це захищає](./encrypted-messages)).

```mermaid
erDiagram
  actors ||--o{ e2ee_accounts : "actor_id"
  actors ||--o{ e2ee_trust_marks : "owner_actor_id, subject_actor_id"
  actors ||--o{ conversations : "actor_low_id, actor_high_id"
  actors ||--o{ blocks : "blocker_actor_id, blocked_actor_id"
  conversations ||--o{ conversation_participants : "conversation_id"
  conversations ||--o{ conversation_keys : "conversation_id"
  conversations ||--o{ messages : "conversation_id"
  conversations ||--o{ message_attachments : "conversation_id"
  messages ||--o{ message_attachments : "message_id"
  messages ||--o{ message_reactions : "message_id"
  actors ||--o{ message_reactions : "actor_id"
  messages ||--o{ message_reaction_removals : "message_id"
  actors ||--o{ message_reaction_removals : "actor_id"
  conversation_keys ||..o{ messages : "key_id"
  messages ||..o{ conversation_participants : "last_message_id, last_read_message_id"
  actors {
    uuid id PK
    text username
    text domain "NULL = локальний"
    text uri UK
  }
  e2ee_accounts {
    uuid actor_id PK, FK
    integer key_version PK
    bytea signing_key "1984 байти"
    bytea encryption_key "1216 байтів"
    bytea signature "3373 байти"
    boolean current "одна на актора"
    bytea recovery_salt "локальна, поточна"
    bytea recovery_bundle "локальна, поточна"
    timestamptz fetched_at "віддалена"
    timestamptz created_at
  }
  e2ee_trust_marks {
    uuid owner_actor_id PK, FK
    uuid subject_actor_id PK, FK
    integer key_version PK
    bytea mark "32 байти"
    timestamptz created_at
  }
  conversations {
    uuid id PK
    uuid actor_low_id FK
    uuid actor_high_id FK
    uuid opened_by_actor_id FK
    timestamptz accepted_at
    timestamptz declined_at
    integer message_retention_minutes
    timestamptz message_retention_chosen_at
    timestamptz created_at
  }
  conversation_participants {
    uuid conversation_id PK, FK
    uuid actor_id PK, FK
    uuid last_message_id
    uuid last_read_message_id
    text catch_up_cursor
    timestamptz catch_up_asked_at
    boolean catch_up_discard
  }
  conversation_keys {
    uuid id PK
    uuid conversation_id FK
    uuid creator_actor_id FK
    integer creator_key_version
    jsonb envelope
    timestamptz created_at
  }
  messages {
    uuid id PK
    uuid conversation_id FK
    uuid sender_actor_id FK
    uuid client_id
    uuid key_id
    bytea ciphertext "NULL після видалення"
    text uri UK
    boolean undelivered
    timestamptz created_at
    timestamptz deleted_at
    timestamptz expires_at
    integer retention_minutes
  }
  message_attachments {
    uuid id PK
    uuid conversation_id FK
    uuid uploader_actor_id FK
    uuid message_id FK
    text storage_key UK
    integer byte_size
    uuid remote_id
    timestamptz created_at
  }
  message_reactions {
    uuid message_id PK, FK
    uuid actor_id PK, FK
    uuid id
    uuid key_id
    bytea ciphertext "284 bytes"
    text uri UK
    boolean undelivered
    timestamptz published_at
  }
  message_reaction_removals {
    uuid message_id PK, FK
    uuid actor_id PK, FK
    timestamptz removed_before
  }
  blocks {
    uuid id PK
    uuid blocker_actor_id FK
    uuid blocked_actor_id FK
    timestamptz created_at
  }
```

### Групові чати

[Зашифровані групові чати](./encrypted-messages#групові-чати) зберігаються на сервері свого власника, у таблицях `group_chat*`. Дві таблиці `remote_group_*` — для людей звідси в групах, які зберігаються на інших серверах.

```mermaid
erDiagram
  actors ||--o{ group_chats : "owner_id"
  actors ||--o{ group_chat_members : "actor_id"
  actors ||--o{ group_chat_keys : "creator_id"
  actors ||--o{ group_chat_key_wraps : "actor_id"
  actors ||--o{ group_chat_messages : "sender_id, subject_id"
  actors ||--o{ group_chat_reactions : "actor_id"
  actors |o--o{ group_chat_attachments : "uploader_id"
  actors ||--o{ remote_group_chats : "actor_id, owner_id"
  group_chats ||--o{ group_chat_members : "chat_id"
  group_chats ||--o{ group_chat_keys : "chat_id"
  group_chats ||--o{ group_chat_messages : "chat_id"
  group_chats |o--o{ group_chat_attachments : "chat_id"
  group_chat_keys ||--o{ group_chat_key_wraps : "key_id"
  group_chat_keys ||--o| group_chat_profiles : "key_id"
  group_chat_messages ||--o{ group_chat_reactions : "message_id"
  group_chat_messages |o--o{ group_chat_attachments : "message_id"
  group_chats {
    uuid id PK
    uuid group_id UK
    uuid owner_id FK
    integer roster
    integer profile_number
    integer profile_key_version
    timestamptz created_at
  }
  group_chat_members {
    uuid chat_id PK, FK
    uuid actor_id PK, FK
    text state "invited, member"
    integer key_version
    jsonb invite
    bytea invite_profile
    timestamptz created_at
    uuid joined_after
    uuid last_read_message_id
    boolean muted
    uuid preference_id
  }
  group_chat_keys {
    uuid id PK
    uuid chat_id FK
    uuid creator_id FK
    integer roster
    jsonb envelope
    timestamptz created_at
  }
  group_chat_key_wraps {
    uuid key_id PK, FK
    uuid actor_id PK, FK
    integer key_version
    bytea wrap "1180 bytes"
  }
  group_chat_profiles {
    uuid key_id PK, FK
    integer number
    bytea ciphertext
  }
  group_chat_messages {
    uuid id PK
    uuid chat_id FK
    uuid sender_id FK
    text kind
    uuid client_id
    uuid key_id
    bytea ciphertext "NULL once deleted"
    uuid subject_id FK
    jsonb proof
    timestamptz created_at
    timestamptz deleted_at
    timestamptz expires_at
  }
  group_chat_reactions {
    uuid message_id PK, FK
    uuid actor_id PK, FK
    uuid key_id
    bytea ciphertext "3657 bytes"
    timestamptz reacted_at
  }
  group_chat_attachments {
    uuid id PK
    uuid chat_id FK
    uuid uploader_id FK
    uuid message_id FK
    text storage_key UK
    integer byte_size
    timestamptz created_at
  }
  remote_group_chats {
    uuid actor_id PK, FK
    uuid chat_id PK
    uuid owner_id FK
    uuid group_id
    jsonb standing
    jsonb invite
    jsonb profile
    uuid preference_id
    timestamptz said_at
    timestamptz asked_at
  }
  remote_group_files {
    uuid owner_id PK
    uuid id PK
    uuid uploader_id
    text storage_key UK
    integer byte_size
    timestamptz used_at
  }
```

## Таблиці

### `actors` і `actor_keys`

| Колонка | Примітки |
| --- | --- |
| `type` | `person` або `group` |
| `username`, `domain` | У локальних `domain` — `NULL`. Унікальні в межах сервера, без урахування регістру |
| `uri`, `inbox_url`, `shared_inbox_url` | ActivityPub id та inbox'и; для локальних акторів їх будує `InstanceUrls`, і вони ніколи не змінюються |
| `display_name`, `summary` | Показуване ім'я і біо (для групи — назва й опис); біо віддаленого актора зберігається як простий текст |
| `verified` | Локальна людина, яку підтвердила адміністрація цього сервера: галочка біля імені. Ставлять адміністратори на сторінці «Модерація» ([Обслуговування](/self-hosting/operations#administrators-and-moderation)); для груп і віддалених акторів база її не дозволяє |
| `public_key_pem` | Ключ віддаленого актора, як його востаннє отримано |
| `icon_url`, `image_url`, `document_read_at` | Де аватар і обкладинка віддаленого актора, як казав його документ, коли його востаннє прочитали (`document_read_at`). Копії тут — у `profile_appearance` людини та в `remote_groups` групи |

`actor_keys` тримає дві пари ключів локального актора, `rsa` (HTTP Signatures) і `ed25519` (Object Integrity Proofs), з ключем `(actor_id, algorithm)`. Fedify нумерує ключі за позицією, тож RSA-пара лишається першою. Їхні публічні id — у [`docs/urls.md`](https://github.com/pletyvo-social/pletyvo/blob/main/apps/backend/docs/urls.md#keys).

### `users` і `refresh_tokens`

`users` — локальний обліковий запис: `email` (у нижньому регістрі, унікальний), `password_hash`, `locale` (`en` або `uk`), `email_verified_at` і `disabled_at`. `actor_id` унікальний — один запис на актора-людину, — і актора не можна видалити, поки запис існує (`ON DELETE RESTRICT`).

Модерація теж живе в обліковому записі. `role` — `user` або `admin`: адміністратор бачить сторінку «Модерація». `disabled_at` — блокування без терміну: увійти не можна, доки адміністратор не розблокує людину. `blocked_until` і `block_reason` — тимчасове блокування, задаються разом: до цього часу людина не може увійти й читає причину, коли пробує; коли час минув, блокування скінчилося (колонки лишаються до наступної дії модерації). Причина — від 1 до 500 символів. `session_generation` зростає з кожним блокуванням: кожен токен доступу й оновлення несе покоління, за якого його видано (вимогу `gen`), і токен старшого покоління не приймається, навіть коли блокування знято, тож ті входи лишаються завершеними.

### `moderation_actions`

Журнал того, що робили адміністратори: рядок на кожне тимчасове блокування та його зняття, блокування без терміну й розблокування, верифікацію та її зняття, з причиною й кінцем блокування. Застосунок пише рядок у тій самій транзакції, що й зміну, і ніколи не читає таблицю, щоб щось вирішити: стан — у `users` і `actors`. `target_actor_id` вказує на актора (`ON DELETE CASCADE`), тож згодом ціллю може стати й група; `moderator_actor_id` — людина-адміністратор, порожня, коли цього актора вже немає. Нові види дій приходять із міграцією, що розширює `moderation_actions_action_check`.

`refresh_tokens` зберігає лише хеш кожного refresh-токена. Токени одного входу мають спільний `family_id`; кожне оновлення позначає старий токен `used_at` і видає новий. Токен, використаний двічі, означає витік, тож відкликається вся родина (`refresh_token_family_revocations`). `expires_at` обмежує один токен (типово 7 днів), `family_expires_at` — увесь вхід (30 днів). Прострочені рядки видаляє запланована задача.

`client` каже, чий це вхід: вебзастосунку (`web`) чи застосунку для телефона (`app`). Вхід із телефона закінчується після 90 днів без використання (`APP_SIGN_IN_TTL`), а іншого кінця не має, тож його `family_expires_at` пересувається з кожним оновленням. А телефон, до якого не дійшла відповідь на оновлення, може його повторити, доки новий токен не використано.

### `blocked_domains`

Сервери, з якими цей не спілкується: нічого, що вони підписали, не приймається, нічого їм не надсилається й нічого з них не завантажується (`FederationBlocks`). Рядок — правило в канонічній формі: домен малими літерами, Unicode-назви як punycode, що охоплює себе й усі імена під собою (`ru` охоплює `ru` і всі `*.ru`), або IP-адреса, що охоплює лише себе. Адміністратори додають і знімають правила на сторінці модерації; міграція, що створює таблицю, додає `ru`. Ніщо інше на неї не посилається: те, що збережено із заблокованого сервера, лишається.

### `instance_settings`

Те, що адміністратори задають для всього сервера в застосунку, щонайбільше в одному рядку: ключ `singleton` може бути лише `true`. `rules` — правила сервера, по одному на елемент, за порядком і без номерів; люди приймають їх під час реєстрації. Немає рядка або список порожній — правил не опубліковано, і під час реєстрації нічого приймати. Хто які правила прийняв, не записується.

### `profiles`, `profile_appearance`, `profile_settings`

Три таблиці один-до-одного з ключем `actor_id`, розділені за тим, хто їх читає і як часто вони змінюються:

| Таблиця | Що тримає |
| --- | --- |
| `profiles` | `links` (до 4, JSON-масив), `location`, `music` (до 500 символів) і `quote` (до 300), `birth_date` і окрему `birth_date_visibility` (`only_me`, `signed_in`, `everyone`) |
| `profile_appearance` | `accent` (`sand`, `oak`, `grey_wood`, `beige`), `cover_pattern` (`weave`, `stripes`, `none`), `avatar_media_id`, `cover_media_id`, `layout` (блоки сторінки по порядку: `about`, `links`, `groups`, `music`, `quote`, `wall`; пропущені `music` чи `quote` бачить лише власник). Групи теж мають рядок, а віддалені люди — щойно скопійовано їхнє зображення: `avatar_source` і `cover_source` тримають адресу, з якої взято кожну копію, тож зображення копіюють знову, лише коли його адреса змінюється |
| `profile_settings` | `profile_visibility` (`everyone`, `signed_in`, `friends`) і `wall_policy` — хто може писати на стіні (`owner_only`, `signed_in`, `nobody_else`) |

### `posts` і `post_media`

| Колонка | Примітки |
| --- | --- |
| `id`, `uri` | UUIDv7 і постійна федеративна адреса `{INSTANCE_URL}/posts/{id}` |
| `author_actor_id` | Хто написав |
| `wall_actor_id` | На чиїй стіні: власній автора, іншої людини чи групи |
| `content_source`, `content_html` | Текст, як його написали, і безпечний HTML із нього (усе екрановано, лише http(s)-посилання) |
| `visibility` | `public`, `followers` або `wall_only` |
| `reply_to_post_id` | Для коментаря: допис, під яким він є |
| `reply_to_comment_id` | Для коментаря-відповіді: коментар, на який він відповідає, під тим самим дописом. Рядок видаленого лишається, але вже не показується |
| `forgotten_source` | Для копії написаного кимось звідси в групі на іншому сервері, забутої, коли тут не лишилося її учасників: слова автора, з якими вона повернеться. Інакше null |
| `edited_at`, `deleted_at` | Видалення стирає текст і медіа, але лишає рядок, щоб федеративний id міг відповісти, що поста більше немає |

Індекс стіни — `(wall_actor_id, id DESC) WHERE deleted_at IS NULL`: сторінка стіни — це `WHERE wall_actor_id = ? AND id < :cursor ORDER BY id DESC`, і вона не зсувається, коли з'являються нові пости.

Хто може читати пост, вирішується в одному місці для запитів — `whereVisible()` у `src/posts/post-visibility.ts` — і в `PostPolicy` для окремого поста.

`post_media` прикріплює до поста до 10 зображень і відео, з них не більше 4 відео, по порядку (`position` від 0 до 9).

### `pending_posts`

Пост із фото чи відео чекає тут, доки його файли не оброблено ([як](./architecture#фото-й-відео-дописів)): `wall` та `input` — те, що надіслав автор, `files` — завантажені файли, `attempts` — скільки було спроб. Рядок зникає, коли пост опубліковано, скасовано або він не вдався. Невдалий лишає сповіщення `post_failed`: текст поста — у `failed_post_text`, причина — у `failure`. `sent_at` заповнюється, коли допис для групи на іншому сервері надіслано туди; після цього автор уже не може його забрати.

### `published_drafts`

Опублікований допис, що чекав, зберігається тиждень за `user_id` і `draft_id`: та сама чернетка, надіслана знову після втраченої відповіді, отримує ту саму відповідь і не публікується двічі. `pending_id` і `wall` — з рядка `pending_posts`.

### `post_reactions`

Одна реакція емодзі на людину й коментар (`post_id` — завжди коментар: дописи верхнього рівня реакцій не беруть). `emoji` — одне емодзі RGI, щонайбільше 64 байти; інше його замінює. `uri` — ідентифікатор `EmojiReact` реакції між серверами: наш для місцевої людини на коментарі іншого сервера, їхній для людини з іншого сервера, порожній в інших випадках. Коментар показує до 20 емодзі з кількостями, а власне емодзі читача — і понад них (`post_reactions_post_id_emoji_idx`); хто що дав, гортається сторінками за актором. Видалення коментаря видаляє його реакції.

### `photo_albums` і `album_photos`

Людина тримає до 100 альбомів, по 200 фото в кожному. `photo_albums` має назву `title` (до 100 символів), необов'язковий опис `description` (до 500) і необов'язкову обкладинку `cover_media_id`; коли обкладинку не вибрано, її заступає найновіше фото. `album_photos` кладе одне зображення (`media` виду `post_image`) в один альбом, з необов'язковим підписом `caption` (до 500) і часом `added_at`, за яким альбом упорядковано. Зображення буває щонайбільше в одному альбомі, а вже прикріплене до поста додати не можна.

Альбоми людей з інших серверів Плетива зберігаються в тих самих таблицях, як їх перелічує їхній сервер. `photo_albums.source_id` — id альбому там (один рядок на власника й id), а `cover_source` — адреса, з якої скопійовано обкладинку. `album_photos.source_id` — id зображення фото там (раз на альбом). Для тутешніх альбомів обидва порожні. Такий альбом показується лише тоді, коли сервер власника перелічує його для глядача, і ніхто тут не може його змінити.

Коли фото прибрати з альбому або видалити альбом, зображення ніде не лишається прикріпленим, і його видаляє запланована задача. Лічильник фото в профілі — це фото з альбомів плюс зображення в його власних постах на його стіні, які глядач може бачити.

### `groups` і `group_members`

Група — це актор типу `group`: її slug, назва й опис лишаються в `actors`, оформлення — у `profile_appearance`. Рядок `groups` додає `topics` (до 5, з GIN-індексом для пошуку), `join_policy` (`open`, `request`, `invite`), `post_policy` (`members`, `admins`) і `created_by_actor_id`.

`group_members` має один рядок на актора й групу з `role` (`member`, `moderator`, `admin`, `owner`) і `status` (`active`, `pending`, `invited`, `banned`). Роль вища за `member` буває лише в активних учасників, і кожен активний учасник має `joined_at`. `revision` зростає з кожною зміною ролі чи стану. У копії членства в групі на іншому сервері `role` завжди `member`, а роль на тому сервері — в `origin_role`: її показують, і місцеві правила зважають на неї лише тоді, коли вирішують, чи показувати заявки на вступ.

`groups.hidden_from_search` не пускає групу в пошук груп, лічильники тем і пошук дописів для всіх, крім її учасників. Група рядка `group_members` — будь-який актор-група (`group_actor_id` вказує на `actors`): група тут або на іншому сервері Плетива, чиї учасники звідси зберігають копію свого членства. `remote_groups` зберігає невелику картку такої групи, поки хтось тут із нею пов'язаний: `rules`, `topics`, `join_policy`, `post_policy`, `accent`, `cover_pattern`, копії аватара й обкладинки (і звідки вони, `avatar_source`, `cover_source`), `members` і `refreshed_at`. Така копія має свій id на сервері групи (`origin_id`) і його `revision`; `ended_group_memberships` зберігає для кожної групи й людини звідси найновіший id, про який відомо, що членство завершено, тож запізніла звістка про нього нічого не змінює. `remote_stickers` зберігає для кожної групи й наліпки там копію її зображення тут. `relayed_writes` зберігає за id чернетки, надіслані між двома серверами, тож надіслана вдруге публікується один раз; старі щогодини прибирає окреме завдання.

### `media`

Один рядок на завантажене чи віддалене зображення або відео: `owner_actor_id`, `kind` (`avatar`, `cover`, `post_image`, `sticker`, `post_video`), `mime`, `width`, `height`, `size`, `blurhash` і `alt_text`; відео має ще `duration_ms`, а його заставка лежить поруч. Заповнено рівно одне з двох: `storage_key` (файл у нас) або `remote_url` (зображення на іншому сервері). Завантаження, яких не використано ні в пості, ні в профілі, ні в альбомі, видаляє запланована задача.

### `follows`

Хто на кого підписаний, між будь-якими двома акторами, локальними чи віддаленими: `status` — `pending` або `accepted`, а `uri` — id активності `Follow`, щоб `Undo` міг її знайти. Підписатися на себе не можна.

### `e2ee_accounts` і `e2ee_trust_marks`

`e2ee_accounts` зберігає записи ключів людей для зашифрованих повідомлень — і місцевих, і з інших серверів: один рядок на людину й версію ключів, з ключем підпису (Ed25519 і ML-DSA-65), ключем шифрування (ML-KEM-768 з X25519) і підписом запису, точно такими, якими їх створив пристрій людини. Одна версія на людину є поточною (`current`, індекс `e2ee_accounts_current_key`). Жодна версія ніколи не видаляється: ключі розмов підписувалися під старими й мають лишатися перевірними.

Поточний рядок місцевої людини містить також `recovery_salt` і `recovery_bundle`: її кореневий секрет, запечатаний на її пристрої ключем відновлення. Сервер не може його відкрити. Рядок людини з іншого сервера має натомість `fetched_at` і ніколи не має запечатаного секрету.

`e2ee_trust_marks` — це те, що пристрої місцевої людини пам'ятають про чиїсь ключі: для `subject_actor_id` і `key_version` — позначка з 32 байтів, яку можуть створити чи перевірити лише пристрої власника. Початок заново з новими ключами видаляє позначки власника, бо їх зроблено під старим кореневим секретом.

### `conversations` і `conversation_participants`

Розмова — це два актори, збережені у сталому порядку (`actor_low_id < actor_high_id`, унікально), і той, хто її відкрив. `accepted_at` робить її розмовою, `declined_at` — відхиленим запитом, а коли немає жодного — це запит, що чекає. Коли обоє людей на цьому сервері, вони ділять один рядок, його ключі та повідомлення. Коли хтось на іншому сервері, кожен сервер тримає власну копію.

`conversation_participants` має один рядок на кожну місцеву людину в розмові: `last_message_id` (останнє повідомлення, яке вона бачить; воно впорядковує її список, а розмови без жодного в списках немає; коли строк повідомлення минає, завдання, що його видаляє, вказує на найновіше з тих, що лишилися) і `last_read_message_id`. Для людини з іншого сервера тут також зберігається, доки надолуження дочитало outbox того сервера (`catch_up_cursor`), коли воно питало востаннє (`catch_up_asked_at`) і чи наступний прохід лише мине надіслане за цей час (`catch_up_discard`: ставиться, коли блокування знято або відхилений запит відкрито знову).

### `conversation_keys`, `messages` і `message_attachments`

`conversation_keys` зберігає конверти ключів розмов такими, якими їх створили пристрої (`envelope`, JSON щонайбільше 16 КіБ): ключ, загорнутий для обох людей і підписаний його творцем під версією `creator_key_version`. Його `id` — це ідентифікатор ключа, який називають повідомлення. Розмова отримує новий ключ, коли хтось із двох починає заново з новими ключами; старі лишаються, для історії.

`messages` має один рядок на повідомлення. `id` дає порядок і посторінкове читання. `client_id` — ідентифікатор, який дав пристрій відправника: унікальний для розмови й відправника, тож повторне надсилання повертає той самий рядок, поки він є. `key_id` не має зовнішнього ключа, бо між серверами повідомлення може прийти раніше за свій ключ розмови. `ciphertext` — щонайбільше 32768 байтів; `uri` — постійний ідентифікатор повідомлення між серверами, унікальний, тож друга доставка відкидається. `undelivered` позначає повідомлення, надіслане, коли отримувач заблокував відправника або відхилив запит: його бачить лише відправник. Коли відхилено запит з іншого сервера, його повідомлення теж так позначаються й спорожнюються (без шифротексту, з `deleted_at`); рядки лишаються, доки не мине їхній строк, щоб пізніше прийняття могло назвати його перше повідомлення. Видалене повідомлення зберігає рядок із `deleted_at` і без шифротексту, щоб пристрій, якого не було, дізнався про видалення. `expires_at` задається, коли рядок зберігають, за `message_retention_minutes` його розмови (null: повідомлення лишаються, так само в кожній розмові, що старша за цю можливість; нова розмова бере `DEFAULT_MESSAGE_RETENTION`). `message_retention_chosen_at` каже, коли хтось у розмові обрав це значення, тут чи на іншому сервері (null: це типове значення сервера); між серверами діє найновіший вибір. Щохвилини завдання видаляє прострочені рядки, разом із видаленими й недоставленими, і їхні файли (`messages_expires_at_idx`, частковий). Повідомлення, що змінило строк, несе встановлене значення в `retention_minutes` (0: видалення вимкнено): його шифротекст каже те саме двом людям, а це значення читають і передають сервери.

`message_reactions` має один рядок на людину й повідомлення: емодзі, зашифроване на пристрої цієї людини, якого сервер не може прочитати. `key_id` називає ключ розмови, яким воно зашифроване, — чинний, коли реакцію дали (не обов'язково ключ повідомлення); `ciphertext` завжди має 284 байти. `uri` — її ідентифікатор між серверами, а `published_at` каже, яка з двох реакцій однієї людини новіша: старішу, що приходить пізніше, відкидають. `undelivered` позначає реакцію, дану, коли інша людина заблокувала того, хто реагує: бачить її лише він, як і з повідомленням. Рядки йдуть разом зі своїм повідомленням. `message_reaction_removals` зберігає для людини й повідомлення, до якого часу інший сервер сказав, що її реакції скасовано (час `Undo`): її реакцію, дану не пізніше й оброблену із запізненням (після повторної спроби), не зберігають. Рядки йдуть разом зі своїм повідомленням.

`message_attachments` має один рядок на зашифрований файл: завантажений тут або оголошений повідомленням з іншого сервера. `message_id` порожній, доки завантаження не візьме якесь повідомлення, а завантаження, яких ніхто не взяв за добу, видаляються щогодини. `storage_key` — де цей сервер тримає шифротекст (`e2ee/` і 64 випадкові шістнадцяткові символи); він порожній для файлу, який поки що є лише на сервері відправника і який забирають, коли хтось уперше його відкриває (`remote_id` — його ідентифікатор там). `byte_size` — зашифрований розмір.

### `group_chats` і `group_chat_members`

`group_chats` має один рядок на кожен зашифрований груповий чат когось звідси (`owner_id`). `group_id` — ідентифікатор, який дав групі пристрій власника і який називає все підписане в ній. `roster` — номер списку людей, який росте з кожною його зміною. `profile_number` лічить зміни назви й аватара, а `profile_key_version` — версія ключів власника, під якою їх підписано. Самої назви в таблиці немає.

`group_chat_members` має один рядок на людину: `invited` або `member`. `key_version` — версія ключів, з якою вона в групі. `invite` — підписане власником запрошення, а `invite_profile` — назва й аватар, запечатані для цієї людини, доки вона не приєднається. `joined_after` — найновіше повідомлення на мить її останнього вступу: їй віддають лише пізніші. Група без сповіщень (`muted`) не надсилає пушів. `preference_id` називає рядок у пуші, що чекає: він новий щоразу, коли змінюється `muted`, тож давніший пуш відкидається.

### `group_chat_keys`, `group_chat_key_wraps` і `group_chat_profiles`

`group_chat_keys` зберігає підписані конверти ключів розмови: `envelope` називає кожну людину й версію її ключів, а `roster` — номер списку, для якого зроблено ключ. Сам ключ, запечатаний для кожної людини, лежить у `group_chat_key_wraps`, по рядку на людину, тож пристрій завантажує лише свій. `group_chat_profiles` містить назву й аватар під ключем розмови, доповнені до сталих розмірів: хто робить новий ключ, той перешифровує їх під нього такими, як підписав власник. Ключі давнішого списку, яких не використовує жодне повідомлення, реакція чи назва, видаляються, коли їм понад добу.

### `group_chat_messages`, `group_chat_reactions` і `group_chat_attachments`

`group_chat_messages` містить повідомлення й рядки між ними, які розрізняє `kind`: `message` або `created`, `joined`, `left`, `removed`, `renamed` і `new_keys`. Такий рядок не має шифротексту. `subject_id` — про кого він, а `proof` — підпис, що це доводить, коли він є. Решта — як у `messages`: видалене повідомлення зберігає рядок без шифротексту, а прострочені рядки видаляються щохвилини. `expires_at` береться з `DEFAULT_MESSAGE_RETENTION`.

`group_chat_reactions` має один рядок на людину й повідомлення, а `group_chat_attachments` — один на зашифрований файл. Його посилання на групу, повідомлення й того, хто завантажив, порожніють, коли тих не стає, і тоді завдання видаляє файл і рядок. Тож у сховищі не лишається файлу, якого не називає жоден рядок, навіть коли видалено людину чи групу.

### `remote_group_chats` і `remote_group_files`

`remote_group_chats` має один рядок на людину звідси й груповий чат деінде: що сервер групи востаннє сказав про її місце в ній (`standing`: запрошена чи в групі, сповіщення, непрочитане, найновіше повідомлення), коли він це сказав за власним годинником (`said_at`; усе давніше пропускається) і коли його востаннє питали (`asked_at`). `invite` і `profile` — запрошення й запечатана назва, для списку. Жодного повідомлення чи ключа такої групи тут немає.

`remote_group_files` називає зашифровані файли тих груп, які цей сервер має тимчасово: той, що хтось звідси надсилає, доки його не забере сервер групи, або копію того, що хтось звідси відкрив. Вони видаляються за добу після останнього звернення.

### `blocks`

Хто кого заблокував і коли. У цій версії блокування зупиняє лише повідомлення.

::: warning Видалення облікового запису
Кожна колонка з актором у цих таблицях має `ON DELETE CASCADE`, але рядки лише вказують на зашифровані файли у сховищі. Сьогодні ніщо не видаляє актора. Те, що згодом видалятиме обліковий запис, має спершу видалити збережені файли розмов цього актора (`message_attachments.storage_key`, через `OpaqueFiles.delete()`), інакше вони лишаться у сховищі, і ніщо на них уже не вказуватиме.
:::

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
| `E2eeAccounts` | `e2ee_accounts`, `e2ee_trust_marks` |
| `Conversations` | `conversations`, `conversation_participants`, `conversation_keys`, `messages`, `message_attachments`, `blocks` |
| `MuteMessagePushes` | `message` серед push-сповіщень, які людина може вимкнути (`notification_settings.muted_types`) |
| `MessageReactions` | `message_reactions` |
| `CommentReactions` | `post_reactions`; сповіщення `reaction`, яке людина може вимкнути |
| `MessageReactionRemovals` | `message_reaction_removals` |
| `MembershipIds` | `ended_group_memberships`; `origin_id` і `revision` у `group_members` |
| `CommentReplies` | `reply_to_comment_id` у `posts` |
| `OriginRole` | `origin_role` у `group_members` |
| `ForgottenWords` | `forgotten_source` у `posts` |
| `GroupChats` | `group_chats`, `group_chat_members`, `group_chat_keys`, `group_chat_key_wraps`, `group_chat_profiles`, `group_chat_messages` |
| `GroupChatExtras` | `group_chat_reactions`, `group_chat_attachments` |
| `RemoteGroupChats` | `remote_group_chats`, `remote_group_files` |
| `AppSignIns` | `client` у `refresh_tokens` |

Щоб змінити схему, напишіть нову міграцію вручну в `src/database/migrations/` (SQL з явними іменами обмежень), оновіть сутності й перевірте:

```sh
pnpm migration:run
pnpm migration:revert
pnpm migration:run
pnpm build && pnpm typeorm migration:generate src/database/migrations/x --dr   # не має знайти змін
```

У розробці застосунок застосовує нові міграції під час запуску. У продакшені вони виконуються як крок релізу (`DB_RUN_MIGRATIONS=false` і сервіс `migrate` у `deploy/compose.yaml`).
