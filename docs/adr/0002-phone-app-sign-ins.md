# 2. Sign-ins of the phone app

- Status: accepted
- Date: 30 December 2026

## Context

The web app keeps its refresh token in an HttpOnly cookie, and its sign-in routes check where a request comes from (`Origin`). A phone app is not a page. It sends no `Origin`, and the safe place for its token is the phone's own secure storage.

Three more things are different on a phone:

- **Answers get lost.** In a tunnel, or when the system puts the app to sleep, the server may have replaced the refresh token while the phone never learned the new one. On the web a token used twice counts as stolen and ends the sign-in. On a phone that would sign people out often, and signing out also removes the keys of their encrypted messages from the device.
- **Versions differ.** Each server comes with the web app that fits it. The phone app comes from a store and meets servers of any age.
- **People expect to stay signed in.** The web's sign-in ends after 7 days without use, and after 30 days in any case.

## Decision

1. The app has sign-in routes of its own, under `/api/v1/auth/app/`. Its refresh token travels only in their JSON bodies. They never read or set the cookie, and the web's routes don't change.
2. Each of them needs the header `X-Pletyvo-App`. A page of another site can't send it, because the server's CORS settings allow only the web app. So the header does the work of the `Origin` check.
3. A sign-in in the app ends after 90 days without use (`APP_SIGN_IN_TTL`) and has no other end.
4. With each refresh the app sends a random number, the *attempt*, and repeats it until an answer comes. While the new token is unused, the same attempt gets the same answer again. A spent token that comes in any other way still ends the sign-in.
5. `GET /api/v1/instance` says how much of the API the server has: `apiLevel`, which is 1 now. Where it is missing, the app says that the server needs an update.

## Options considered

### How the app signs in

| Option | For | Against |
| --- | --- | --- |
| The web's routes, with the cookie | Nothing to add to the server. | The `Origin` check would have to let requests without one through, and the token would lie among the system's cookies. |
| A second mode of the web's routes | Few routes. | One route with two behaviours: a change made for the phone could break the web's sign-in. |
| **Routes of their own** | The web's sign-in stays as it is, and the API's documentation shows plainly what the app sends and gets. | Six more routes to keep up. |

### An answer lost on the way

| Option | For | Against |
| --- | --- | --- |
| As on the web: a second use ends the sign-in | The strictest rule, and it was there already. | A tunnel can sign a person out, and to read their messages they need the recovery key again. |
| The spent token works for a minute more | Simple, and common elsewhere. | It works for a thief in that minute too, and a phone may come back hours later. |
| **The same attempt gets the same answer** | It works whenever the phone comes back. A thief who has only the token is noticed as before. | The app must write the attempt down before it sends it. |

The server doesn't keep the answer to repeat it. It works the new token out from the spent one, the attempt and a key of its own, so its database still holds nothing but hashes.

### How long a sign-in lasts

A fixed end, as on the web, would ask for the password every month. With no end at all, a forgotten phone would stay signed in for good. 90 days without use is between the two, and whoever runs the server can change it.

## Consequences

- The web's sign-ins and the app's are in one table, so a block, a ban or signing out everywhere ends both.
- A lost phone stays signed in while someone uses it. The API can end one sign-in or all of them (`/auth/sessions`, `/auth/logout-all`), but no app has a page for that yet.
- An app that made up a new attempt, instead of repeating the one it wrote down, would sign its user out.
- The app works with servers from this version on. When it comes to need something newer, `apiLevel` goes up.
