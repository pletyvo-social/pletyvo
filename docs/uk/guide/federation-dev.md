# Два сервери для розробки

Щоб випробувати федерацію вручну, потрібні два сервери Pletyvo, які бачать один одного. Одна команда запускає обидва на вашому комп'ютері, кожен зі своєю базою даних, ключами Redis і вебзастосунком.

## Чому так

- Браузери вважають кожне ім'я `*.localhost` локальним, тож `a.localhost` і `b.localhost` не потребують запису в `/etc/hosts`, а кукі в них окремі. (Два сервери на `localhost:3101` і `localhost:3102` ділили б кукі.)
- Сервери працюють по http. Fedify, бібліотека федерації, відмовляється від приватних адрес і шукає людей лише через https. Перемикач для розробки `FEDERATION_ALLOW_INSECURE=true` знімає обидва обмеження: федерація може звертатися до localhost і доставляти туди, а пошук, що нічого не знайшов через https, повторюється через http.
- Скрипт вмикає цей перемикач у двох env-файлах, які створює.

::: danger Ніколи у продакшені
`FEDERATION_ALLOW_INSECURE` лише для розробки. Через нього інші сервери могли б змусити ваш звертатися до власної мережі. Сервер не запуститься з ним, якщо `NODE_ENV=production`.
:::

## Два сервери

| | A | B |
| --- | --- | --- |
| Вебзастосунок | `http://a.localhost:5101` | `http://b.localhost:5102` |
| Бекенд | `http://a.localhost:3101` | `http://b.localhost:3102` |
| Адреса | `@alice@a.localhost:3101` | `@bob@b.localhost:3102` |
| База даних | `pletyvo_a` | `pletyvo_b` |
| Префікс Redis | `pletyvo-a:` | `pletyvo-b:` |

Postgres і Redis — контейнери з `compose-dev.yaml` (`pnpm db:up`). Інші назви контейнерів: `PG_CONTAINER` і `REDIS_CONTAINER`.

## Команди

Запускайте в `apps/backend`; усе згенероване лежить у `apps/backend/var/federation-dev/` (git його ігнорує).

```sh
scripts/federation-dev.sh up       # бази, env-файли, збірка, чотири процеси
scripts/federation-dev.sh seed     # alice на A, bob на B
scripts/federation-dev.sh status   # що працює і як називається кожен сервер
scripts/federation-dev.sh restart  # перезібрати й перезапустити обидва бекенди
scripts/federation-dev.sh logs a   # стежити за логом бекенду (a або b)
scripts/federation-dev.sh down     # зупинити все
scripts/federation-dev.sh reset    # down, потім видалити бази, ключі Redis і згенеровані файли
```

`pnpm federation:dev <команда>` робить те саме.

## Облікові записи

`seed` створює `alice@a.test` на A і `bob@b.test` на B, обидва з паролем `pletyvo-dev-password`. Відкрийте два вебзастосунки у двох вікнах браузера, увійдіть кожен під своїм іменем і знайдіть `@bob@b.localhost:3102` як alice (а `@alice@a.localhost:3101` як bob).

## Логи і чистий старт

Кожен процес пише в `var/federation-dev/{a,b}-api.log` і `{a,b}-web.log`. `reset` видаляє обидві бази, обидва префікси Redis і всі згенеровані файли, тож наступний `up` починає з нуля.
