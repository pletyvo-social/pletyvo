# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

One responsive web app for phones and computers. It installs as a PWA on Android, iOS and desktop; there are no native apps and no app store listing.

## Users

**Friends and family.** Everyday people, not technical, who mostly use a phone to keep up with people they know: read what friends posted, write on a wall, share photos and videos, send a private message.

They don't need to know what a server or federation is. Servers and addresses (`@name@server`) stay in the background and show only where they matter: signing in, adding a friend from another server, choosing who sees a post.

One more role exists in the app: an **administrator** of a server, who blocks, bans and verifies people and blocks other servers on the Moderation pages.

## Product Purpose

Pletyvo (Ukrainian «плетиво», "weave") is a cosy, federated social network with walls, posts and groups, the way social networks used to feel. It is built around people and communities, not engagement.

It exists so that people can keep in touch without ads, an algorithmic feed, AI-generated content or tracking. It is non-commercial free software from Ukraine (AGPL-3.0).

**Open:** how success is measured. No goals or numbers are set. The app collects no analytics, so usage data can't be assumed.

## Positioning

- The feed is chronological, from friends and groups only. There is no ranking to tune and nothing recommended.
- Anyone can run a server. People on different Pletyvo servers are friends, comment, message each other and use each other's groups as if they were on one. Other fediverse software can follow public groups.
- Private messages are end-to-end encrypted with post-quantum keys, between servers too. The server can't read them.
- No trackers, third-party analytics, CDNs or Google Fonts.

## Operating Context

- Mostly a phone, in the browser or installed to the home screen, with a bottom menu: Feed, Friends, Groups, Messages, Me. Computers get a side menu. The layout changes at 900px.
- Everything except sign-in, sign-up and the server's rules needs an account.
- Each server has its own rules, administrators and settings: sign-ups may be closed, and email confirmation and captcha are optional.
- The app shell opens offline; content needs the network.
- The app updates itself in the background and must not lose what a person is writing.
- Status: early development. The first public server is pletyvo.net.ua.

## Capabilities and Constraints

**What people can do**

- Profile with a wall, avatar, cover, pattern, bio, photos and albums; a choice of who sees the profile.
- Posts with photos and videos on their own or a friend's wall and in groups, each with its own visibility; comments, reactions and reposts; stickers.
- Friends, including on other servers, through friend requests.
- Groups: post as yourself, as a group profile (persona) or as the group.
- Encrypted one-to-one messages with videos, files, stickers, reactions and round video messages recorded in the chat. Messages are deleted after a set time (90 days by default) that either person can change.
- Encrypted group chats of up to 100 people, also from other servers, with a name and a picture. The person who made one invites and removes people; anyone can mute one.
- Search, notifications (with optional push), a light and a dark colour scheme.

**Constraints that design must keep**

- Every string exists in English and Ukrainian. Ukrainian is often longer and has four plural forms.
- Colours come only from the theme's CSS custom properties (`--color-*`), never raw values: a person picks the scheme, and palettes of their own are planned.
- No requests to third parties: fonts, icons, images and scripts are served by the app itself.
- The server can't read, search or scan private messages, and can't restore them after a lost recovery key. The interface must never suggest that it can.
- People's own content (names, posts) is never translated.

**Not built yet:** personal palettes, moving an account to another server, reporting a message to moderators, third-party client apps, more languages.

## Brand Commitments

- **Name:** Pletyvo, «Плетиво» in Ukrainian, stressed on the first syllable. The name stands for federation: servers are threads of one weave.
- **Assets:** `src/assets/brand/icon.svg` (symbol) and `src/assets/brand/wordmark.svg` (Cyrillic wordmark). In other languages the Latin name is set in Comfortaa.
- **Colour schemes by name:** «Затишок» (Zatyshok, cosy; light, the default) and «Жарина» (Zharyna, ember; dark).
- **Voice, as the app writes now:** short, plain and warm, without jargon, exclamation marks or pressure. It says what happens and what to do next: "No messages with Olena yet. Say hello."
- **Ukrainian terms:** «емодзі» for emoji, «смайли» for smileys (not «смайлики»), «заблоковано» for someone blocked on a server (not «бан»), «допис» for a post, «наліпка» for a sticker.

## Evidence on Hand

- Screenshots of the app: `docs/screenshots/` in the repository root (feed, profile and group, on a computer and a phone).
- A running public server (pletyvo.net.ua) and a list of public servers (pletyvo.social/servers).
- What the encryption protects and what it doesn't: `docs/guide/encrypted-messages.md`.

There are no testimonials, user numbers, press or security audits. Don't invent them. The post-quantum library has had no independent audit.

## Product Principles

1. **People first, machinery hidden.** If a screen needs someone to understand servers or keys, explain it in one plain sentence or take it away.
2. **Calm over engagement.** Nothing pushes people to stay longer, return or post more: no recommendations, no ranking, no ads.
3. **The person decides who sees what.** Visibility is stated before publishing, in words, and defaults never surprise.
4. **Honest about limits.** Say plainly what privacy and encryption don't cover, and never lose or hide what someone wrote without telling them.
5. **The phone comes first, both languages are equal.** A screen is done when it works at phone width in Ukrainian and in English.

## Accessibility & Inclusion

**WCAG 2.2 level AA** for all design work: contrast (4.5:1 for text, 3:1 for large text and controls) in both colour schemes, full keyboard use with visible focus, names for screen readers in both languages, and reduced motion respected.

Touch targets are 44px where the layout allows, which is more than AA asks.
