import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource } from 'typeorm';
import type { z } from 'zod';
import type { Actor } from '../actors/actor.entity.js';
import { ActorsService } from '../actors/actors.service.js';
import { type ActivityEvent, ActivityLog } from '../common/activity-log.js';
import { AppException } from '../common/app.exception.js';
import type { Viewer } from '../common/viewer.js';
import { BetweenServers, Unreachable } from '../federation/between-servers.js';
import { Budget, inTurns } from '../federation/relay-budget.js';
import { RemoteActors } from '../federation/remote-actors.js';
import { ofServer } from '../federation/remote-wall-posts.js';
import { MediaService } from '../media/media.service.js';
import type {
  CreatePersonaInput,
  DeletePersonaQuery,
  UpdatePersonaInput,
} from '../personas/persona.schemas.js';
import type { PersonaList, PersonaView } from '../personas/persona.views.js';
import { ProfilesService } from '../profiles/profiles.service.js';
import type { SentPicture } from './group-members-api.schemas.js';
import {
  remoteIdentitiesSchema,
  type RemotePersona,
  remotePersonaSchema,
} from './group-members-api.views.js';
import {
  PICTURES_TIMEOUT_MS,
  RemoteGroupWriting,
} from './remote-group-writing.service.js';
import { RemoteGroupsService } from './remote-groups.service.js';

const personaNotFound = () =>
  new AppException(
    HttpStatus.NOT_FOUND,
    'PERSONA_NOT_FOUND',
    'errors.personas.notFound',
  );

/**
 * Personas people here have in groups on other servers: they live there,
 * with the group, and are made, shown and changed through its server
 * (docs/guide/federation.md). Who plays one is known here only from what
 * that server answers each time, and is never kept.
 */
@Injectable()
export class RemoteGroupPersonas {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly groups: RemoteGroupsService,
    private readonly writing: RemoteGroupWriting,
    private readonly servers: BetweenServers,
    private readonly remoteActors: RemoteActors,
    private readonly actors: ActorsService,
    private readonly profiles: ProfilesService,
    private readonly media: MediaService,
    private readonly activity: ActivityLog,
  ) {}

  /** The viewer's live personas in the group; none on a server that takes none from here. */
  async mine(viewer: Viewer, name: string): Promise<PersonaList> {
    const group = await this.groups.group(viewer, name);
    if (!(await this.writing.takesAll(group))) return { items: [] };
    const { personas } = await this.groups.act(viewer, group, () =>
      this.groups.call(
        viewer,
        group,
        'GET',
        `/groups/${this.groups.slugOf(group)}/identities`,
        remoteIdentitiesSchema,
      ),
    );
    const views: (PersonaView | null)[] = [];
    await inTurns([...personas.entries()], 3, async ([n, persona]) => {
      views[n] = await this.viewOf(group, persona);
    });
    return { items: views.filter((view) => view !== null) };
  }

  async create(
    viewer: Viewer,
    name: string,
    { avatarMediaId, ...input }: CreatePersonaInput,
  ): Promise<PersonaView> {
    const group = await this.groups.group(viewer, name);
    await this.writing.ready(group);
    const avatar = await this.avatar(viewer, avatarMediaId);
    const made = await this.groups.act(viewer, group, () =>
      this.groups.call(
        viewer,
        group,
        'POST',
        `/groups/${this.groups.slugOf(group)}/personas`,
        remotePersonaSchema,
        { ...input, avatar },
        PICTURES_TIMEOUT_MS,
      ),
    );
    const view = await this.viewOf(group, made, avatarMediaId);
    if (!view) throw this.groups.unreachable(group);
    this.record('persona.created', viewer, view.actor.id);
    return view;
  }

  /** The persona at `name` (`@p_…@server`), as its server shows it to the viewer. */
  async view(viewer: Viewer, name: string): Promise<PersonaView> {
    const actor = await this.actor(viewer, name);
    const persona = await this.ask(
      viewer,
      actor,
      'GET',
      '',
      remotePersonaSchema,
    );
    return this.shown(actor, persona);
  }

  async update(
    viewer: Viewer,
    name: string,
    { avatarMediaId, ...input }: UpdatePersonaInput,
  ): Promise<PersonaView> {
    const actor = await this.actor(viewer, name);
    const persona = await this.ask(
      viewer,
      actor,
      'PATCH',
      '',
      remotePersonaSchema,
      {
        ...input,
        ...(avatarMediaId !== undefined && {
          avatar: await this.avatar(viewer, avatarMediaId),
        }),
      },
    );
    await this.store(actor, persona);
    this.record('persona.updated', viewer, actor.id);
    return this.shown(actor, persona, avatarMediaId);
  }

  async remove(
    viewer: Viewer,
    name: string,
    { withPosts }: DeletePersonaQuery,
  ): Promise<void> {
    const actor = await this.actor(viewer, name);
    await this.ask(viewer, actor, 'DELETE', `?withPosts=${withPosts}`, null);
    if (withPosts)
      await this.store(actor, {
        actor: { name: null },
        bio: null,
        avatar: null,
      });
    this.record('persona.deleted', viewer, actor.id);
  }

  /** The persona's actor, on a server that takes them from here. */
  private async actor(viewer: Viewer, name: string): Promise<Actor> {
    const address = this.groups.address(name);
    if (!address || !viewer.id) throw personaNotFound();
    let actor: Actor;
    try {
      actor = await this.remoteActors.find(viewer, address.name, address.host);
    } catch (error) {
      if (error instanceof AppException && error.getStatus() === 404)
        throw personaNotFound();
      throw error;
    }
    if (!(await this.writing.takesAll(actor))) throw personaNotFound();
    return actor;
  }

  private async ask<S extends z.ZodType>(
    viewer: Viewer,
    actor: Actor,
    method: 'GET' | 'PATCH' | 'DELETE',
    query: string,
    schema: S | null,
    body?: object,
  ): Promise<z.infer<S>> {
    try {
      return await this.groups.call(
        viewer,
        actor,
        method,
        `/personas/${encodeURIComponent(actor.username!)}${query}`,
        schema,
        body,
        PICTURES_TIMEOUT_MS,
      );
    } catch (error) {
      if (error instanceof Unreachable) throw this.groups.unreachable(actor);
      throw error;
    }
  }

  /**
   * Its name, bio and picture here, as its server just answered them (its
   * document, read again now, may still be an older copy); the picture is
   * copied in the background.
   */
  private async store(
    actor: Actor,
    {
      actor: { name },
      bio,
      avatar,
    }: Pick<RemotePersona, 'bio'> & {
      actor: Pick<RemotePersona['actor'], 'name'>;
      avatar: { url: string } | null;
    },
  ): Promise<void> {
    const { type, uri, username, domain, inboxUrl } = actor;
    const { sharedInboxUrl, imageUrl, publicKeyPem } = actor;
    await this.actors.upsertRemote({
      type,
      uri,
      username,
      domain: domain!,
      inboxUrl,
      sharedInboxUrl,
      imageUrl,
      publicKeyPem,
      displayName: name,
      summary: bio,
      iconUrl: avatar?.url ?? null,
    });
  }

  /** The address here of an avatar the person uploaded, for that server to copy. */
  private async avatar(
    viewer: Viewer,
    mediaId: string | null,
  ): Promise<SentPicture | null> {
    if (!mediaId) return null;
    await this.db.transaction((manager) =>
      this.media.claim(manager, viewer.actorId, [mediaId], 'avatar'),
    );
    const image = (await this.media.images([mediaId])).get(mediaId);
    return image ? { url: image.url, alt: image.altText } : null;
  }

  private async shown(
    server: Actor,
    persona: RemotePersona,
    avatarMediaId?: string | null,
  ): Promise<PersonaView> {
    const view = await this.viewOf(server, persona, avatarMediaId);
    if (!view) throw this.groups.unreachable(server);
    return view;
  }

  /**
   * As the app shows it; null when its actor can't be read, or isn't of
   * the answering server. With `avatarMediaId`, the upload it was just
   * given, until its copy comes (or none, when it was taken away).
   */
  private async viewOf(
    server: Actor,
    there: RemotePersona,
    avatarMediaId?: string | null,
  ): Promise<PersonaView | null> {
    if (
      !ofServer(server, there.actor.uri) ||
      !ofServer(server, there.group.uri)
    )
      return null;
    const budget = new Budget();
    const [actor, owner] = await Promise.all([
      this.servers.actorAt(there.actor.uri, budget),
      there.writtenBy &&
        this.servers.actorAt(there.writtenBy.actor.uri, budget),
    ]);
    if (!actor) return null;
    const summaries = await this.profiles.summaries([
      actor.id,
      ...(owner ? [owner.id] : []),
    ]);
    const summary = summaries.get(actor.id);
    if (!summary) return null;
    const given =
      avatarMediaId === undefined
        ? undefined
        : ((await this.media.images([avatarMediaId])).get(
            avatarMediaId ?? '',
          ) ?? null);
    const writer = owner && summaries.get(owner.id);
    return {
      actor: {
        ...summary,
        type: 'persona',
        displayName: there.actor.name,
        avatar: given === undefined ? summary.avatar : given,
        persona: { accent: there.accent, deleted: there.deleted },
      },
      bio: there.bio,
      accent: there.accent,
      group: {
        slug: there.group.handle,
        handle: there.group.handle,
        name: there.group.name ?? there.group.handle,
      },
      createdAt: there.createdAt,
      deleted: there.deleted,
      writtenBy:
        writer && there.writtenBy
          ? { actor: writer, visibleTo: there.writtenBy.visibleTo }
          : null,
      ownerVisibleTo: there.ownerVisibleTo,
      permissions: there.permissions,
    };
  }

  private record(
    event: ActivityEvent,
    viewer: Viewer,
    targetActorId: string,
  ): void {
    this.activity.record(event, {
      userId: viewer.id ?? undefined,
      actorId: viewer.actorId,
      targetActorId,
    });
  }
}
