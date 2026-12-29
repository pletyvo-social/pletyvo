import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { I18nKey } from '@nestjs/i18n';
import { InjectRepository } from '@nestjs/typeorm';
import { isActor } from '@fedify/vocab';
import { Repository } from 'typeorm';
import { z } from 'zod';
import { Actor } from '../actors/actor.entity.js';
import { ActorsService } from '../actors/actors.service.js';
import { AppException } from '../common/app.exception.js';
import type { Viewer } from '../common/viewer.js';
import { FederationBlocks } from '../federation-blocks/federation-blocks.service.js';
import { MAX_PERSONAS_PER_GROUP } from '../personas/persona-options.js';
import { MAX_COMMENT_LENGTH } from '../posts/post-options.js';
import { InstanceUrls } from '../instance/instance-urls.js';
import {
  FEDERATION_SETTINGS,
  FederationService,
  type FederationSettings,
} from './federation.service.js';
import { type Budget, LATER } from './relay-budget.js';
import { toRemoteActor } from './remote-actor.js';
import { missingAnswer } from './remote-actor-lookup.js';
import { SignedFetch } from './signed-fetch.js';

/** The APIs between Pletyvo servers: for groups, for people, and for group chats. */
type ServerApi = '/group-members-api' | '/people-api' | '/group-chats-api';

/** The other server didn't answer, or not with anything usable. */
export class Unreachable extends Error {}

/** The most of an answer read, unless the caller says: a page of posts with their words. */
const MAX_ANSWER_BYTES = 1024 * 1024;

/**
 * What each API is about, not found: said when the person asking is no
 * longer known here (nobody to sign for).
 */
const NOT_FOUND: Record<ServerApi, [string, I18nKey]> = {
  '/group-members-api': ['GROUP_NOT_FOUND', 'errors.groups.notFound'],
  '/people-api': ['PROFILE_NOT_FOUND', 'errors.profiles.notFound'],
  '/group-chats-api': [
    'GROUP_CHAT_UNAVAILABLE',
    'errors.groupChat.unavailable',
  ],
};

/** A body of JSON, or null when it isn't JSON. */
const jsonOf = (body: Buffer): unknown => {
  try {
    return JSON.parse(body.toString('utf8'));
  } catch {
    return null;
  }
};
/** The numbers the texts of some errors name: the same on every server. */
const LIMITS: Record<string, { max: number }> = {
  PERSONA_LIMIT: { max: MAX_PERSONAS_PER_GROUP },
  COMMENT_TOO_LONG: { max: MAX_COMMENT_LENGTH },
};
/** What an error of the API between servers says: its code, when it has one. */
const errorEnvelopeSchema = z.object({ errorCode: z.string() });

/**
 * Asking another Pletyvo server, for people here: signed requests of the
 * APIs between servers (a group's, a person's), and the people its
 * answers name, read from their servers within a request's Budget.
 */
@Injectable()
export class BetweenServers {
  constructor(
    @InjectRepository(Actor) private readonly actorRows: Repository<Actor>,
    private readonly actors: ActorsService,
    private readonly federation: FederationService,
    private readonly signed: SignedFetch,
    private readonly urls: InstanceUrls,
    @Inject(FEDERATION_SETTINGS) private readonly settings: FederationSettings,
    private readonly blocks: FederationBlocks,
  ) {}

  /**
   * A signed request of the API between servers, in `viewer`'s name, to
   * `target`'s server; the answer read with `schema` (none for a 204). Its
   * errors whose codes `relayed` has come back as this server's for the
   * same code; silence, a failure there or an answer that isn't what the
   * schema says, as Unreachable.
   */
  async call<S extends z.ZodType>(
    viewer: Viewer,
    target: Actor,
    api: ServerApi,
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    path: string,
    schema: S | null,
    relayed: Record<string, I18nKey>,
    body?: object,
    timeoutMs?: number,
    maxBytes = MAX_ANSWER_BYTES,
  ): Promise<z.infer<S>> {
    const as = await this.actors.findById(viewer.actorId);
    if (!as) {
      const [code, key] = NOT_FOUND[api];
      throw new AppException(HttpStatus.NOT_FOUND, code, key);
    }
    const url = new URL(`${api}${path}`, target.uri);
    let answer: { status: number; body: Buffer };
    try {
      answer =
        method === 'GET'
          ? await this.signed.get(as, url, {
              accept: 'application/json',
              maxBytes,
              errorBodies: true,
              timeoutMs,
            })
          : await this.signed.send(as, url, {
              method,
              body,
              maxBytes,
              errorBodies: true,
              timeoutMs,
            });
    } catch {
      throw new Unreachable();
    }
    if (answer.status >= 200 && answer.status < 300) {
      if (!schema) return undefined as z.infer<S>;
      const parsed = schema.safeParse(jsonOf(answer.body));
      if (!parsed.success) throw new Unreachable();
      return parsed.data;
    }
    const errorCode = errorEnvelopeSchema.safeParse(jsonOf(answer.body)).data
      ?.errorCode;
    // Its own key only: not one of every object's (`constructor`, ...).
    const key =
      errorCode && Object.hasOwn(relayed, errorCode)
        ? relayed[errorCode]
        : null;
    if (errorCode && key && answer.status >= 400 && answer.status < 500)
      throw new AppException(answer.status, errorCode, key, LIMITS[errorCode]);
    // Anything else (a 404 without its error, from a proxy in front of
    // it) says nothing about what was asked: silence.
    throw new Unreachable();
  }

  /**
   * The actor at `uri`: known here, or read from its server and kept. None
   * on a blocked server, even one known here: the server asked may pass
   * on what they write, and nothing new of theirs comes in.
   */
  async actorAt(uri: string, budget: Budget): Promise<Actor | null> {
    const actor = await this.actorOrLater(uri, budget);
    return actor === LATER ? null : actor;
  }

  /**
   * As `actorAt()`, telling one that may still be had (`LATER`: their server
   * was silent or busy, or time ran out) from one that can't (null).
   */
  async actorOrLater(
    uri: string,
    budget: Budget,
  ): Promise<Actor | null | typeof LATER> {
    if (await this.blocks.isBlockedUrl(uri)) return null;
    // Someone here (a comment of theirs, relayed back), or known already.
    const known =
      (await this.actorRows.findOneBy({ uri })) ??
      (await this.actors.findRemote(uri));
    if (known) return known;
    if (budget.spent()) return LATER;
    // Fedify answers null when the actor's document can't be fetched,
    // whatever the reason: whether one of them may pass is kept here.
    let mayPass = false;
    try {
      const ctx = this.federation.context();
      const documentLoader: typeof ctx.documentLoader = (url, options) =>
        ctx.documentLoader(url, options).catch((error: unknown) => {
          if (!missingAnswer.safeParse(error).success) mayPass = true;
          throw error;
        });
      let timer: NodeJS.Timeout | undefined;
      const object = await Promise.race([
        ctx.lookupObject(uri, { documentLoader }),
        new Promise<typeof LATER>((resolve) => {
          timer = setTimeout(resolve, budget.left(), LATER);
        }),
      ]).finally(() => clearTimeout(timer));
      if (object === LATER) return LATER;
      if (!isActor(object)) return mayPass ? LATER : null;
      const input = await toRemoteActor(
        object,
        documentLoader,
        this.settings.allowInsecure,
      );
      if (!input) return mayPass ? LATER : null;
      if (input.domain === this.urls.domain) return null;
      return await this.actors.upsertRemote(input);
    } catch {
      return LATER;
    }
  }
}
