<p align="center">
  <img src="apps/frontend/src/assets/brand/icon.svg" width="72" height="72" alt="">
</p>

<h1 align="center">Pletyvo · Плетиво</h1>

<p align="center">
  A cosy, federated social network with walls, posts and groups, the way social networks used to feel.<br>
  No ads. No algorithmic feed. No AI-generated content.
</p>

<p align="center">
  <a href="LICENSE">AGPL-3.0</a> · pletyvo.net.ua (coming soon) · English · Українська
</p>

---

> **Status: early development.** The interface and federation are under active development; the web app is connected to the backend API.

*Pletyvo* (Ukrainian *плетиво*, "weave") is a social network built around **people and communities, not engagement**. It has a profile with a wall your friends can write on, posts, and groups. You can also **run your own server**. Servers talk to each other, so people on different servers can be friends, join each other's groups and read each other's walls.

It is a non-commercial, open-source project from Ukraine, built in English and Ukrainian from day one.

## The name

**Плетиво** (*Pletyvo*) is Ukrainian for a weave: threads interlaced into one fabric. The name is a direct metaphor for federation. Independent servers are the threads, and together they make one network.

**How to say it:** PLEH-ty-vo, with the stress on the first syllable (IPA /ˈplɛtɪʋɔ/).

## Screenshots

<table>
  <tr>
    <td><img src="docs/screenshots/desktop-feed.png" alt="Feed: chronological posts from friends and groups across servers"></td>
    <td><img src="docs/screenshots/desktop-profile.png" alt="Profile with a wall, cover customisation and wall posts"></td>
  </tr>
  <tr>
    <td align="center"><b>Feed</b>: newest first, from friends and groups on any server</td>
    <td align="center"><b>Profile</b>: wall, cover and pattern, who can see your posts</td>
  </tr>
  <tr>
    <td colspan="2"><img src="docs/screenshots/desktop-group.png" alt="Group page with the posting-as persona switch"></td>
  </tr>
  <tr>
    <td colspan="2" align="center"><b>Group</b>: post as yourself, as an in-group persona, or as the group</td>
  </tr>
</table>

<p align="center">
  <img src="docs/screenshots/mobile-feed.png" width="240" alt="Feed on a phone">
  &nbsp;
  <img src="docs/screenshots/mobile-profile.png" width="240" alt="Profile on a phone">
  &nbsp;
  <img src="docs/screenshots/mobile-group.png" width="240" alt="Group on a phone">
</p>
<p align="center"><i>On phones, a bottom menu: Feed, Groups, Messages, Me.</i></p>

## Principles

- **Federated.** Anyone can host a server, and servers interoperate over ActivityPub, so Pletyvo is part of the wider fediverse. You can move your profile to another server.
- **Privacy first.** You choose who sees your profile and each post. No trackers, no third-party analytics, no CDN or Google Fonts. Private messages are end-to-end encrypted, with post-quantum keys: the server can't read them (the server side is built, the screens come next).
- **Calm by design.** The feed is chronological. There are no ads, no recommendation algorithm and no AI-generated content.
- **Yours to shape.** You can customise your profile today. Personal colour palettes are coming.
- **Installable.** Pletyvo is a web app you can install on your phone or computer (Android, iOS, desktop), with no app store and no tracking.
- **Multilingual.** English and Ukrainian from the start, with more languages to come.
- **Non-commercial and free software** under [AGPL-3.0](LICENSE).

## MVP scope

| Area | What's in the MVP |
| --- | --- |
| **Profile** | Profile page with avatar, cover, bio and stats; profile appearance (cover colour, pattern); privacy setting for who can see the profile |
| **Wall and posts** | Write on your own or a friend's wall; per-post visibility (everyone / friends / only me); likes and comment counts |
| **Feed** | Chronological feed from friends and groups, filterable by *All / Friends / Groups* |
| **Groups** | Create and join groups; group page with description, members, moderators and posts; group profiles (personas) to post as, posting as the group, and a pinned post |
| **Accounts** | Sign-up and sign-in, sessions with refresh tokens |
| **Media** | Image uploads for avatars, covers and posts |
| **Federation (basic)** | WebFinger and NodeInfo; ActivityPub actors for users and groups; follow and receive posts across servers |
| **Self-hosting** | Docker Compose setup with PostgreSQL and Redis |
| **Installable web app** | Add to home screen on Android, iOS and desktop; opens full screen; app shell works offline |
| **Notifications** | A bell for friend requests, posts on your wall and group news, live while the app is open; optional push to a closed browser (Web Push, through the browser's own push service); a switch per kind |
| **i18n** | Full UI in English and Ukrainian |

## Roadmap

**Now: MVP**
- [x] Brand, «Zatyshok» palette and design (desktop and mobile)
- [x] Frontend: feed, profile with wall, group page, theming via CSS variables, en/uk ([`apps/frontend`](apps/frontend))
- [x] Installable web app (PWA): manifest, icons, offline app shell
- [x] Backend: config, accounts and authentication, profiles, posts and wall, feed, groups, media ([`apps/backend`](apps/backend))
- [x] Federation basics: WebFinger, NodeInfo, ActivityPub actors and inbox (via [Fedify](https://fedify.dev))
- [x] Connect the frontend to the API
- [x] Self-hosting guide ([`docs/self-hosting`](docs/self-hosting))
- [ ] First public server at pletyvo.net.ua

**Next**
- [x] **Personas in groups**: a separate in-group profile (for example a D&D character) with its own name, avatar and bio. You post in the group as that persona and decide whether your main profile is visible.
- [ ] **Personal palettes**: every user can pick or build their own colour theme
- [x] Friends (mutual follow), comments, reposts and notifications
- [ ] Moderation tools, including blocking across servers
- [ ] Account export and import; moving your account between servers (ActivityPub `Move`)

**Later**
- [x] **End-to-end encrypted private messages**, with post-quantum keys: the server side and the encryption package ([`packages/e2ee`](packages/e2ee)), also between Pletyvo servers. [What it protects and what it doesn't](docs/guide/encrypted-messages.md)
- [x] Private messages in the web app
- [x] Topic-based group discovery
- [ ] Compatibility with Mastodon-style client apps (OAuth for third-party clients)
- [ ] More interface languages

## Tech stack

- **Monorepo:** pnpm workspaces
- **Frontend:** React, TypeScript, Vite, React Router, i18next, vite-plugin-pwa (Workbox). Self-hosted Inter and Comfortaa fonts
- **Backend:** NestJS, TypeORM, PostgreSQL, Redis
- **Federation:** ActivityPub (WebFinger, NodeInfo, actors) via Fedify
- **Message encryption:** ML-KEM-768 with X25519, Ed25519 with ML-DSA-65, AES-256-GCM, on the device only ([`packages/e2ee`](packages/e2ee), built on [noble](https://paulmillr.com/noble/))

## Getting started

Requirements: Node.js (see [`.nvmrc`](.nvmrc)) and pnpm.

```sh
pnpm install

# frontend at http://localhost:5173 (proxies /api to the backend)
pnpm --filter frontend dev

# backend (needs Postgres and Redis)
pnpm --filter backend db:up
cp apps/backend/.env.example apps/backend/.env   # then fill in the empty values
pnpm --filter backend start:dev
```

See [`apps/frontend/README.md`](apps/frontend/README.md) for how theming and translations work.

## Contributing

The project is at an early stage. Issues and ideas are welcome. Please keep the principles above in mind: no trackers or third-party telemetry, and every UI string in both English and Ukrainian.

## License

[GNU Affero General Public License v3.0](LICENSE). If you run a modified version of Pletyvo on a server, you must share your changes with its users.
