# Архітектура модулів

Ця сторінка описує бекенд у `apps/backend`: його модулі NestJS, за що відповідає кожен і як вони залежать один від одного. Джерело істини — код: `src/app.module.ts` перелічує модулі, а `*.module.ts` кожного модуля каже, що він імпортує й експортує.

## Два обличчя одного сервера

Той самий процес відповідає двом видам клієнтів:

| | API для клієнта | Федерація |
| --- | --- | --- |
| Хто звертається | Вебзастосунок Плетива | Інші сервери (Плетиво, Mastodon, ...) |
| Де | `/api/v1/...` (версіонування в URI) | Корінь: `/users/:name`, `/groups/:slug`, `/posts/:id`, `/inbox`, `/.well-known/*`, `/nodeinfo/2.1` |
| Хто обробляє | Контролери Nest | [Fedify](https://fedify.dev), підключений як middleware перед body parser'ами Nest |
| Автентифікація | Bearer access-токен, refresh-токен у HttpOnly cookie | HTTP Signatures та Object Integrity Proofs, перевіряє Fedify |
| Формат | JSON, описаний у `docs/openapi.yaml` | ActivityStreams JSON-LD |

Тож `/posts/:id` — постійний федеративний ідентифікатор поста, а `/api/v1/posts/:id` — той самий пост для вебзастосунку. Контролери поза API (сторінки федерації, файли медіа) позначені `VERSION_NEUTRAL`, щоб лишатися в корені. Повний перелік федеративних адрес — у [`docs/urls.md`](https://github.com/pletyvo-social/pletyvo/blob/main/apps/backend/docs/urls.md).

## Модулі

```mermaid
flowchart TD
  Posts[PostsModule] --> Groups[GroupsModule]
  Posts --> Profiles[ProfilesModule]
  Groups --> Profiles
  Auth[AuthModule] --> Profiles
  Auth --> Users[UsersModule]
  Federation[FederationModule] --> Profiles
  Federation --> Follows[FollowsModule]
  Profiles --> Actors[ActorsModule]
  Profiles --> Media[MediaModule]
  Actors --> Instance[InstanceModule]
  Media --> Instance
```

Діаграма показує доменні модулі; стрілки ведуть від модуля до модулів, які він імпортує (непрямі залежності опущено: `PostsModule`, наприклад, імпортує й `ActorsModule`, `MediaModule` та `InstanceModule`). Інфраструктурні модулі глобальні й описані в таблиці нижче. Залежності йдуть в один бік: ніхто не імпортує `PostsModule` чи `FederationModule`, а `ActorsModule`, `UsersModule`, `FollowsModule` і `InstanceModule` не імпортують жодного іншого доменного модуля.

### Інфраструктура

| Модуль | Тека | Що робить |
| --- | --- | --- |
| `ConfigModule` | `src/config` | Читає змінні середовища й перевіряє їх через Zod (`env.schema.ts`). Код читає їх через `ConfigService<Env, true>`, ніколи через `process.env`. |
| `I18nModule` | `src/i18n` | Англійський та український каталоги для кожної помилки й листа. |
| `DatabaseModule` | `src/database` | З'єднання TypeORM (`dataSourceOptions()`, спільне з CLI та тестами) і написані вручну міграції. |
| `ActivityLogModule` | `src/common/activity-log.ts` | `ActivityLog.record()`: один запис журналу на кожну дію людини, лише з ідентифікаторами. |
| `AuthenticationModule`, `AuthorizationModule` | `src/auth` | Глобальні guard'и Nest: перший визначає користувача з access-токена, другий виконує політики `@Can()`. |
| `RateLimitModule` | `src/rate-limit` | `@nestjs/throttler`: м'який ліміт на користувача чи IP і суворіші — для входу, створення груп і завантажень. |
| `HealthModule` | `src/health` | `GET /api/v1/health` для балансувальників; відповідає 503 під час зупинки. |

Глобальні guard'и виконуються в порядку імпорту: автентифікація визначає користувача, авторизація його читає, а обмежувач частоти рахує запити на користувача.

Спільні частини, що не є модулями, лежать у `src/common`: `AppException` і фільтр помилок (кожна помилка має вигляд `{ statusCode, errorCode, message, issues? }`), Zod-пайп валідації, `newId()` для UUIDv7 і годинник.

### Доменні модулі

| Модуль | Тека | Чим володіє | Маршрути (`/api/v1`) |
| --- | --- | --- | --- |
| `InstanceModule` | `src/instance` | `InstanceUrls`: єдине місце, що будує канонічні адреси; правила локальних імен | немає |
| `ActorsModule` | `src/actors` | `actors`, `actor_keys`: люди й групи, локальні та віддалені, і їхні пари ключів | немає |
| `UsersModule` | `src/users` | `users`: локальні облікові записи, кожен прив'язаний до одного актора-людини | немає |
| `AuthModule` | `src/auth` | `refresh_tokens`: реєстрація, вхід, оновлення токенів з ротацією і виявленням повторного використання, сесії | `/auth/*` |
| `ProfilesModule` | `src/profiles` | `profiles`, `profile_appearance`, `profile_settings`, з `ProfilePolicy` | `/profiles/*` |
| `GroupsModule` | `src/groups` | `groups`, `group_members`: створення груп, вступ, ролі, запрошення, бани, з `GroupPolicy` | `/groups/*` |
| `PostsModule` | `src/posts` | `posts`, `post_media`: стіни, пости, стрічка, з `PostPolicy` | `/walls/*`, `/posts/*`, `/feed` |
| `MediaModule` | `src/media` | `media`: завантаження, перекодування у WebP, локальне або S3-сховище, прибирання невикористаних файлів | `/media` і файли на `/media/*` |
| `FollowsModule` | `src/follows` | `follows`: хто на кого підписаний, локально чи віддалено | поки немає |
| `FederationModule` | `src/federation` | Fedify: актори, outbox'и, пости, inbox'и (`Follow`, `Undo`), WebFinger, NodeInfo, доставка | кореневі шляхи |

## Домовленості всередині модуля

Доменний модуль має однакову структуру:

| Файл | Роль |
| --- | --- |
| `*.entity.ts` | Сутності TypeORM, точно відповідають міграціям |
| `*.schemas.ts` | Zod-схеми тіл запитів, параметрів і query |
| `*.views.ts` | Zod-схеми тіл відповідей, названі через `.meta({ id })`; сервіси повертають виведені з них типи |
| `*.controller.ts` | Тонкі контролери: кожен маршрут має один `@ApiRoute()` (опис, доступ, статус, помилки), який також застосовує `@Public()` чи необов'язкову автентифікацію і HTTP-код |
| `*.service.ts` | Логіка й запити |
| `*.policy.ts` | Хто що може робити; використовується `@Can()` і сервісами |
| `*.spec.ts`, `*.db-spec.ts` | Юніт-тести поруч із кодом; тести з базою поруч із кодом |

E2e-тести HTTP-контракту — у `apps/backend/test/`.

## Запит крок за кроком

Пост на чужій стіні, `POST /api/v1/walls/olena/posts`:

1. **Guard автентифікації** читає bearer-токен і визначає користувача (або відповідає 401).
2. **Обмежувач частоти** зараховує запит цьому користувачу.
3. **Пайп валідації** перевіряє тіло за Zod-схемою з `post.schemas.ts` (400 `VALIDATION_FAILED` з перекладеними помилками).
4. **`PostsController`** викликає `PostsService`.
5. **`WallsService`** знаходить стіну за іменем. Люди й групи мають спільний простір імен, тож `olena` може бути і тим, і тим; стіна людини слухається її налаштувань приватності, стіна групи — політики постів групи.
6. **`PostPolicy`** вирішує, чи може цей користувач там писати.
7. **`PostsService`** перетворює текст на безпечний HTML (`render-post.ts`), зберігає пост з UUIDv7 та постійним `uri`, записує `post.created` у журнал дій і після коміту транзакції надсилає подію `post.created`.
8. Тіло відповіді формує `post.views.ts`.

## Як пост потрапляє на інші сервери

Пости не викликають федерацію напряму. `PostsService` надсилає події, а `FederationModule` їх слухає:

```mermaid
sequenceDiagram
  participant Web as Вебзастосунок
  participant Posts as PostsService
  participant Bus as EventEmitter
  participant Delivery as FederationDelivery
  participant Queue as Черга Fedify (Redis)
  participant Remote as Віддалені inbox'и
  Web->>Posts: POST /api/v1/walls/:wall/posts
  Posts->>Posts: зберегти пост, коміт
  Posts-->>Bus: post.created { postId }
  Posts->>Web: 201 Created
  Bus-->>Delivery: @OnEvent(post.created)
  Delivery->>Queue: Create(Note) підписникам
  Queue->>Remote: підписаний POST у кожен inbox
```

Редагування надсилає `Update`, видалення — `Delete`, так само (`post.edited`, `post.deleted`). Сервер залишають лише `public`-пости, а також `followers`-пости, які людина пише на своїй стіні: вони йдуть лише її друзям з інших серверів, і за адресою `/posts/:id` їх віддають тільки їм, на підписаний запит. Черга працює в процесі застосунку; невдалі доставки Fedify повторює. Так само виходять і дружби з людьми з інших серверів: `FriendFederation` перетворює події `friend.*` місцевої людини на `Follow`, `Accept`, `Reject` і `Undo`. І вподобання теж: `LikeFederation` надсилає вподобання місцевою людиною поста чи коментаря, написаного на іншому сервері, туди як `Like`, а коли людина його забирає — `Undo` цього `Like`. Коментарі доступні за своєю адресою `/posts/:id` як відповіді (`inReplyTo`) на свій пост, якщо інші сервери можуть бачити цей пост, і виходять так само (`comment.created`, `comment.edited`, `comment.deleted`): на сервер самого поста, якщо його написано там, інакше — на сервери, куди пішов пост.

Вхідні активності йдуть зворотним шляхом: Fedify перевіряє підпис, `InboxHandlers` обробляє `Follow` (для людини це запит у друзі, на який вона відповідає; для групи — приймається одразу), `Accept`, `Reject` та `Undo`, `RemotePosts` зберігає публічні пости людей, на яких тут хтось підписаний (`Create`, `Update` і `Delete` для `Note`, лише як простий текст; пост, що цитує тутешній публічний пост, стає його поширенням, як зроблене тут, і автор поста отримує сповіщення), їхні пости для друзів, коли тут є хтось із їхніх друзів (читають їх лише ці друзі; коли тут не лишається жодного, пости видаляються), і відповіді на збережені тут пости від усіх, хто може цей пост читати, якщо їх адресовано його читачам: усім або, під постом для друзів, підписникам його автора, як Плетиво надсилає коментарі під таким постом (як коментарі під ним; автор поста отримує сповіщення), а віддалені актори зберігаються в `actors` із заповненим `domain`, тож локальний код працює з ними як з усіма. Те, що надсилають інші сервери, перевіряється через Zod (`remote-actor.ts`), перш ніж наш код це прочитає.

## Куди додавати нове

Наступні етапи додають модулі такої ж форми: лайки й коментарі поруч із `PostsModule`, друзі поверх `FollowsModule`, персони в групах як окремі актори. Коли додаєте модуль:

- дайте йому власну теку й модуль та імпортуйте його в `AppModule`;
- додайте міграцію для його таблиць, яка проходить `migration:run` і `migration:revert`;
- якщо федерація має про щось знати, надсилайте подію, а не імпортуйте `FederationModule`;
- додайте назву `ActivityEvent` для кожної нової дії та ключі i18n обома мовами.
