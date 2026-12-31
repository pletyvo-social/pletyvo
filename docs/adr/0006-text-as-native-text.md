# 6. Posts as the phone's own text

- Status: accepted
- Date: 31 December 2026

## Context

The server sends the words of a post or a comment as HTML. It makes that HTML itself, from plain text, also for what comes from other servers: paragraphs, line breaks and links whose words are their address. The web app cleans it once more and hands it to the browser.

An app has no browser on its pages. React Native draws text of its own and knows no HTML. So something has to turn one into the other, and a few things depend on what that is:

- **The text is a stranger's.** It may come from a server that nobody here knows. Nothing in it may run, load a picture or lead somewhere unseen.
- **There is a lot of it.** A feed is a long list of posts, and each has to be measured before it can be drawn.
- **People read it their own way.** With large letters, with a screen reader, or by holding a word to copy it.
- **A phone shows no address.** A browser shows where a link leads before one follows it. In an app nobody sees that `bаnk.example` is written with a Cyrillic а.

## Decision

1. The phone app draws posts and comments with the system's own text.
2. `parsePost` in `packages/core` reads the server's HTML into paragraphs of words, line breaks and links. It drops everything else. Only addresses with `http` and `https` come out as links.
3. It is one pass over the text and needs no page, so it works in every app and is tested without a phone. The web app's tests give the same posts to it and to a browser, and compare what comes out.
4. `linkTarget` in `packages/core` says where a link leads. If its words name another site, or its letters can be taken for others, the app shows the real address and asks before opening it. Holding any link shows its address too.
5. The web app keeps drawing posts as HTML. For it, nothing changes.

## Options considered

### How a post is drawn

| Option | For | Against |
| --- | --- | --- |
| A web view for each post | It shows HTML as the web app does. | Each is a browser of its own: dozens in one feed, slow to start and heavy in memory. Its height is known only after it has loaded, so the list would jump. It is one more place where a stranger's text could run. |
| A library that turns HTML into native views | It is ready to use and knows many elements. | We need three elements. A library brings a parser and styles for all of them, and each is one more thing to keep safe and up to date. |
| Structured text from the server | The app would parse nothing. | It would be a second form of every post in the API, for servers of different ages. Older servers don't send it, so the app would need the parser as well. |
| **Our own reader for the HTML we make** | Small, and shared by all apps. Nothing but words and addresses can come out, whatever goes in. Large text, screen readers and copying work as everywhere on the phone. | If the server's HTML gets a new element, the reader has to learn it. Until then the app shows its words without it. |

### Where a link is checked

| Option | For | Against |
| --- | --- | --- |
| Ask before every link | Nobody is ever surprised. | People stop reading a question that always comes. |
| Never ask | It is fast. | A link can pass for another one, and a phone gives no hint. |
| **Ask when a link may mislead, and show the address when it is held** | The question is rare, so it means something. | The rule has to know what misleads. It errs on the side of asking. |

## Consequences

- A new kind of formatting has to be added in three places: the server, the web app's cleaning and `parsePost`. The tests that compare the last two fail if one is forgotten.
- An older app shows new formatting as plain words. It never shows markup, and it doesn't break.
- The same reader gives the text to edit and the caption under a photo, so these no longer need a page either.
- Selecting text works within a paragraph, not across a whole post, because each paragraph is a text of its own.
