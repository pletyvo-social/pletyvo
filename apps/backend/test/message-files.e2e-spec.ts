import { randomBytes, randomUUID } from 'node:crypto';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { ConfigService } from '@nestjs/config';
import { encryptFile, generateFileKey } from '@pletyvo/e2ee';
import type { Env } from '../src/config/env.schema.js';
import { AttachmentsCleanup } from '../src/conversations/attachments.cleanup.js';
import { MAX_ATTACHMENT_BYTES } from '../src/e2ee/e2ee-sizes.js';
import { createTestApp, registerUser, type TestApp } from './support/app.js';
import { Device, type Person, type PlainFile } from './support/e2ee-device.js';

describe('Encrypted files in messages (e2e)', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });

  afterAll(async () => {
    await t.app.close();
  });

  const http = () => t.http();
  const name = (person: Person) => person.account.username;
  const device = async () => Device.setUp(t, await registerUser(t));

  const befriend = async (a: Person, b: Person) => {
    await http()
      .post('/api/v1/friends/requests')
      .set(a.auth)
      .send({ address: name(b) })
      .expect(200);
    await http()
      .post(`/api/v1/friends/requests/${name(a)}/accept`)
      .set(b.auth)
      .expect(200);
  };

  /** Alice and Bob, friends, with their conversation. */
  const chat = async () => {
    const [alice, bob] = [await device(), await device()];
    await befriend(alice.person, bob.person);
    const { id } = await alice.open(name(bob.person));
    return { alice, bob, id };
  };

  const photo = (bytes = 200_000): PlainFile => ({
    name: 'Звіт за грудень.pdf',
    type: 'application/pdf',
    bytes: randomBytes(bytes),
  });

  const at = (id: string) => `/api/v1/conversations/${id}/attachments`;
  /** An upload as the API answers it, whatever the status. */
  const post = (by: Device, id: string, bytes: Buffer) =>
    http().post(at(id)).set(by.person.auth).attach('file', bytes, 'file');
  const link = (by: Device, id: string, attachmentId: string) =>
    http()
      .get(`${at(id)}/${attachmentId}`)
      .set(by.person.auth);
  /** Ciphertext of the right shape, of nothing in particular. */
  const sealed = async (bytes = 1000) =>
    Buffer.from(await encryptFile(generateFileKey(), randomBytes(bytes)));

  /** Where the storage keeps what a link points to. */
  const onDisk = (url: string) => {
    const dir = t.app
      .get<ConfigService<Env, true>>(ConfigService)
      .get('MEDIA_DIR', { infer: true });
    return join(resolve(dir), new URL(url).pathname.slice('/media/'.length));
  };
  const stored = (url: string) =>
    access(onDisk(url)).then(
      () => true,
      () => false,
    );

  it('a file goes from one person to the other, and only they can read it', async () => {
    const { alice, bob, id } = await chat();
    const file = photo();

    const sent = await alice.sendFile(id, 'Ось звіт', file);

    expect(sent.attachments).toHaveLength(1);
    const [row] = await bob.read(id);
    expect(row.payload).toMatchObject({
      text: 'Ось звіт',
      attachments: [
        { name: file.name, type: file.type, size: file.bytes.length },
      ],
    });
    expect(row.view.attachments).toEqual(sent.attachments);
    const ref = row.payload!.attachments[0];
    // The message names the file as the row does.
    expect(ref.id).toBe(row.view.attachments[0].ref);
    const got = await bob.download(id, row.view, ref);
    expect(Buffer.from(got).equals(Buffer.from(file.bytes))).toBe(true);
    // Its sender reads it back too, as on another device of theirs.
    const again = await Device.recover(t, alice.person, alice.recoveryKeyText);
    const [mine] = await again.read(id);
    const back = await again.download(
      id,
      mine.view,
      mine.payload!.attachments[0],
    );
    expect(Buffer.from(back).equals(Buffer.from(file.bytes))).toBe(true);
  });

  it('the server stores ciphertext under a random name, and serves it as bytes', async () => {
    const { alice, bob, id } = await chat();
    const file: PlainFile = {
      name: 'таємний-план.txt',
      type: 'text/plain',
      // Text that would be easy to find again.
      bytes: Buffer.from('Зустрічаємось о сьомій біля ратуші. '.repeat(400)),
    };
    const sent = await alice.sendFile(id, '', file);
    const [attachment] = sent.attachments;

    const { body } = await link(bob, id, attachment.id).expect(200);

    expect(body).toEqual({ url: expect.any(String), size: attachment.size });
    const path = new URL(body.url).pathname;
    expect(path).toMatch(
      /^\/media\/e2ee\/(?:[0-9a-f]{3}\/){10}[0-9a-f]{2}\/[0-9a-f]{32}$/,
    );
    const bytes = await readFile(onDisk(body.url));
    expect(bytes.length).toBe(attachment.size);
    expect(bytes.length).toBeGreaterThan(file.bytes.length);
    expect(bytes.includes(Buffer.from(file.bytes.subarray(0, 64)))).toBe(false);
    expect(bytes.includes(Buffer.from('ратуші'))).toBe(false);
    for (const hidden of [file.name, 'text/plain'])
      for (const encoding of ['utf8', 'utf16le'] as const)
        expect(bytes.includes(Buffer.from(hidden, encoding))).toBe(false);
    // Nothing a browser would show or run: bytes to save.
    const res = await http().get(path).expect(200);
    expect(res.headers['content-type']).toBe('application/octet-stream');
    expect(res.headers['content-disposition']).toMatch(/^attachment/);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['cache-control']).toBe(
      'public, max-age=31536000, immutable',
    );
    expect(res.headers['content-length']).toBe(String(attachment.size));
  });

  it('still serves a file stored before the paths had folders', async () => {
    const flat = `/media/e2ee/${'0f'.repeat(32)}`;
    const file = onDisk(`http://any.example${flat}`);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, 'ciphertext');

    const res = await http().get(flat).expect(200);

    expect(res.headers['content-type']).toBe('application/octet-stream');
  });

  it('gives the link to the two people of the conversation only', async () => {
    const { alice, bob, id } = await chat();
    const carol = await device();
    const sent = await alice.sendFile(id, '', photo(5000));
    const [attachment] = sent.attachments;
    const waiting = await alice.upload(id, photo(5000));

    await link(alice, id, attachment.id).expect(200);
    await link(bob, id, attachment.id).expect(200);
    const outside = await link(carol, id, attachment.id).expect(404);
    expect(outside.body.errorCode).toBe('CONVERSATION_NOT_FOUND');
    await http()
      .get(`${at(id)}/${attachment.id}`)
      .expect(401);
    const unknown = await link(bob, id, randomUUID()).expect(404);
    expect(unknown.body.errorCode).toBe('ATTACHMENT_NOT_FOUND');
    await link(bob, id, 'not-an-id').expect(400);
    // An upload no message has taken is its uploader's alone.
    await link(alice, id, waiting.id).expect(200);
    const early = await link(bob, id, waiting.id).expect(404);
    expect(early.body.errorCode).toBe('ATTACHMENT_NOT_FOUND');
    // And a file is asked for in its own conversation.
    const other = await alice.open(name(carol.person));
    const elsewhere = await link(alice, other.id, attachment.id).expect(404);
    expect(elsewhere.body.errorCode).toBe('ATTACHMENT_NOT_FOUND');
  });

  it('takes no upload from outside the conversation, into a request, or from who blocked the other', async () => {
    const { alice, bob, id } = await chat();
    const carol = await device();
    const file = await sealed();

    const outside = await post(carol, id, file).expect(404);
    expect(outside.body.errorCode).toBe('CONVERSATION_NOT_FOUND');
    await http().post(at(id)).attach('file', file, 'file').expect(401);

    // A request that waits: for neither of the two, until it is accepted.
    const request = await carol.open(name(alice.person));
    await carol.send(request.id, 'Добрий день');
    for (const by of [carol, alice]) {
      const refused = await post(by, request.id, file).expect(403);
      expect(refused.body.errorCode).toBe('CHAT_REQUEST_NO_FILES');
    }
    await alice.send(request.id, 'Вітаю');
    await post(carol, request.id, file).expect(201);

    await http()
      .put(`/api/v1/blocks/${name(bob.person)}`)
      .set(alice.person.auth)
      .expect(204);
    const blocked = await post(alice, id, file).expect(403);
    expect(blocked.body.errorCode).toBe('MESSAGES_BLOCKED_BY_YOU');
    // Who is blocked is not told: their upload is taken.
    await post(bob, id, file).expect(201);
  });

  it('checks what an upload is by its size and its first bytes', async () => {
    const { alice, id } = await chat();

    const good = await post(alice, id, await sealed(0)).expect(201);
    expect(good.body).toEqual({
      id: expect.any(String),
      ref: good.body.id,
      size: 28,
    });

    const short = await post(alice, id, (await sealed(0)).subarray(0, 27));
    expect(short.status).toBe(422);
    expect(short.body.errorCode).toBe('ATTACHMENT_INVALID');
    const plain = await post(
      alice,
      id,
      Buffer.from('%PDF-1.7 not encrypted'.repeat(4)),
    );
    expect(plain.status).toBe(422);
    expect(plain.body.errorCode).toBe('ATTACHMENT_INVALID');
    const none = await http().post(at(id)).set(alice.person.auth).expect(400);
    expect(none.body.errorCode).toBe('FILE_REQUIRED');

    // The largest file, and one byte over.
    const largest = await sealed(0);
    const full = Buffer.concat([
      largest.subarray(0, 12),
      Buffer.alloc(MAX_ATTACHMENT_BYTES - 12),
    ]);
    await post(alice, id, full).expect(201);
    const over = await post(alice, id, Buffer.concat([full, Buffer.alloc(1)]));
    expect(over.status).toBe(413);
    expect(over.body.errorCode).toBe('ATTACHMENT_TOO_LARGE');
  });

  it('a message takes its sender`s own uploads, each once', async () => {
    const { alice, bob, id } = await chat();
    const upload = await alice.upload(id, photo(3000));
    const send = async (by: Device, files: (typeof upload)[], more = {}) =>
      http()
        .post(`/api/v1/conversations/${id}/messages`)
        .set(by.person.auth)
        .send({ ...(await by.seal(id, 'з файлом', { files })), ...more });

    // Someone else's upload, and one that doesn't exist.
    const theirs = await send(bob, [upload]);
    expect(theirs.status).toBe(422);
    expect(theirs.body.errorCode).toBe('ATTACHMENT_INVALID');
    const missing = await send(alice, [], { attachmentIds: [randomUUID()] });
    expect(missing.body.errorCode).toBe('ATTACHMENT_INVALID');
    const twice = await send(alice, [], {
      attachmentIds: [upload.id, upload.id],
    });
    expect(twice.body.errorCode).toBe('ATTACHMENT_INVALID');
    const many = await send(alice, [], {
      attachmentIds: Array.from({ length: 11 }, () => randomUUID()),
    });
    expect(many.status).toBe(400);
    expect(many.body.errorCode).toBe('VALIDATION_FAILED');

    const first = await send(alice, [upload]);
    expect(first.status).toBe(201);
    expect(first.body.attachments).toEqual([
      { id: upload.id, ref: upload.id, size: expect.any(Number) },
    ]);
    // In a message already: no second one takes it.
    const second = await send(alice, [upload]);
    expect(second.status).toBe(422);
    expect(second.body.errorCode).toBe('ATTACHMENT_INVALID');
    expect(await bob.read(id)).toHaveLength(1);
  });

  it('a send repeated with the same client id leaves its file attached once', async () => {
    const { alice, bob, id } = await chat();
    const upload = await alice.upload(id, photo(3000));
    const later = await alice.upload(id, photo(3000));
    const body = await alice.seal(id, 'один раз', { files: [upload] });
    const send = (more = {}) =>
      http()
        .post(`/api/v1/conversations/${id}/messages`)
        .set(alice.person.auth)
        .send({ ...body, ...more });

    const first = await send().expect(201);
    const again = await send().expect(200);
    // Also with other files, or none: the first message is the answer.
    const other = await send({ attachmentIds: [later.id] }).expect(200);
    const bare = await send({ attachmentIds: [] }).expect(200);

    for (const repeat of [again, other, bare])
      expect(repeat.body).toEqual(first.body);
    const rows = await bob.read(id);
    expect(rows).toHaveLength(1);
    expect(rows[0].view.attachments).toEqual([
      { id: upload.id, ref: upload.id, size: expect.any(Number) },
    ]);
    // The other upload is still free for a message of its own.
    const next = await alice.send(id, 'другий', { files: [later] });
    expect(next.attachments.map((file) => file.id)).toEqual([later.id]);
  });

  it('deleting a message deletes its files, for both people', async () => {
    const { alice, bob, id } = await chat();
    const sent = await alice.sendFile(id, 'ненадовго', photo(4000));
    const kept = await alice.sendFile(id, 'лишається', photo(4000));
    const [attachment] = sent.attachments;
    const { url } = (await link(bob, id, attachment.id).expect(200)).body;
    const keptUrl = (await link(bob, id, kept.attachments[0].id).expect(200))
      .body.url;
    expect(await stored(url)).toBe(true);

    await http()
      .delete(`/api/v1/conversations/${id}/messages/${sent.id}`)
      .set(alice.person.auth)
      .expect(204);

    for (const by of [alice, bob]) {
      const gone = await link(by, id, attachment.id).expect(404);
      expect(gone.body.errorCode).toBe('ATTACHMENT_NOT_FOUND');
    }
    expect(await stored(url)).toBe(false);
    await http().get(new URL(url).pathname).expect(404);
    const rows = await bob.read(id);
    expect(rows.map((row) => row.view.attachments.length)).toEqual([1, 0]);
    expect(await stored(keptUrl)).toBe(true);
    await link(bob, id, kept.attachments[0].id).expect(200);
  });

  // Moves the clock a day on: keep it last.
  it('deletes uploads no message took after a day, files and all', async () => {
    const { alice, id } = await chat();
    const unused = await alice.upload(id, photo(2000));
    const used = await alice.sendFile(id, 'у листі', photo(2000));
    const urlOf = async (attachmentId: string) =>
      (await link(alice, id, attachmentId).expect(200)).body.url as string;
    const [unusedUrl, usedUrl] = [
      await urlOf(unused.id),
      await urlOf(used.attachments[0].id),
    ];
    const cleanup = t.app.get(AttachmentsCleanup);

    await cleanup.run();
    expect(await stored(unusedUrl)).toBe(true);

    t.clock.advance(25 * 60 * 60 * 1000);
    // A day on, her access token is over: she signs in again.
    const signedIn = await http()
      .post('/api/v1/auth/login')
      .set('Origin', t.origin)
      .send({
        email: alice.person.account.email,
        password: alice.person.account.password,
      })
      .expect(200);
    alice.person.auth.Authorization = `Bearer ${signedIn.body.accessToken as string}`;
    const fresh = await alice.upload(id, photo(2000));
    const freshUrl = await urlOf(fresh.id);
    expect(await cleanup.run()).toBeGreaterThanOrEqual(1);

    expect(await stored(unusedUrl)).toBe(false);
    await link(alice, id, unused.id).expect(404);
    await http().get(new URL(unusedUrl).pathname).expect(404);
    // What it can no longer take is refused, not sent without its file.
    const late = await http()
      .post(`/api/v1/conversations/${id}/messages`)
      .set(alice.person.auth)
      .send(await alice.seal(id, 'запізно', { files: [unused] }));
    expect(late.status).toBe(422);
    expect(late.body.errorCode).toBe('ATTACHMENT_INVALID');
    for (const url of [usedUrl, freshUrl]) expect(await stored(url)).toBe(true);
    await link(alice, id, used.attachments[0].id).expect(200);
  });
});
