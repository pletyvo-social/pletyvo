import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import type { Actor } from '../actors/actor.entity.js';
import { type ActivityEvent, ActivityLog } from '../common/activity-log.js';
import type { Viewer } from '../common/viewer.js';
import { databaseNow } from '../federation/relay-budget.js';
import { InstanceUrls } from '../instance/instance-urls.js';
import { MediaService } from '../media/media.service.js';
import type { SentPicture } from './group-members-api.schemas.js';
import {
  type RemoteMember,
  remoteGroupCardSchema,
  remoteMemberSchema,
} from './group-members-api.views.js';
import type { MemberStatus } from './group-options.js';
import type {
  InviteInput,
  MembersQuery,
  UpdateGroupInput,
  UpdateMemberInput,
} from './group.schemas.js';
import type { GroupView, MemberPage, MemberView } from './group.views.js';
import { RemoteGroupWriting } from './remote-group-writing.service.js';
import { RemoteGroupsService } from './remote-groups.service.js';

/** How long a change waits for the group's server to fetch its pictures. */
const PICTURES_TIMEOUT_MS = 20_000;

/**
 * What people here do as moderators, admins and owners of groups on other
 * Pletyvo servers (docs/guide/federation.md): sent to the group's server
 * in their name, which alone decides whether their role allows it. A
 * server that gives people elsewhere no roles (`groupMembers` 1) isn't
 * asked.
 */
@Injectable()
export class RemoteGroupModeration {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly groups: RemoteGroupsService,
    private readonly writing: RemoteGroupWriting,
    private readonly urls: InstanceUrls,
    private readonly media: MediaService,
    private readonly activity: ActivityLog,
  ) {}

  /** Changes the group's settings and pictures; the group as it is now. */
  async update(
    viewer: Viewer,
    name: string,
    { avatarMediaId, coverMediaId, ...input }: UpdateGroupInput,
  ): Promise<GroupView> {
    const group = await this.ready(viewer, name);
    const [avatar, cover] = await Promise.all([
      this.picture(viewer, avatarMediaId, 'avatar'),
      this.picture(viewer, coverMediaId, 'cover'),
    ]);
    const asked = await databaseNow(this.db);
    const card = await this.groups.act(viewer, group, () =>
      this.groups.call(
        viewer,
        group,
        'PATCH',
        `/groups/${this.groups.slugOf(group)}`,
        remoteGroupCardSchema,
        { ...input, avatar, cover },
        PICTURES_TIMEOUT_MS,
      ),
    );
    this.record('group.remote_updated', viewer, group);
    return this.groups.taken(viewer, group, card, asked);
  }

  /** Its members, requests, invitations or bans, as its server shows them to the person. */
  async members(
    viewer: Viewer,
    name: string,
    query: MembersQuery,
  ): Promise<MemberPage> {
    // An older server knows its members alone, whatever is asked.
    if (query.status !== 'active') await this.ready(viewer, name);
    return this.groups.memberList(viewer, name, query);
  }

  async invite(
    viewer: Viewer,
    name: string,
    { handle }: InviteInput,
  ): Promise<MemberView> {
    const group = await this.ready(viewer, name);
    const member = await this.groups.act(viewer, group, () =>
      this.groups.call(
        viewer,
        group,
        'POST',
        `/groups/${this.groups.slugOf(group)}/invitations`,
        remoteMemberSchema,
        { handle: this.address(handle) },
      ),
    );
    return this.changed('group.remote_member_invited', viewer, group, member);
  }

  async updateMember(
    viewer: Viewer,
    name: string,
    member: string,
    input: UpdateMemberInput,
  ): Promise<MemberView> {
    const group = await this.ready(viewer, name);
    const now = await this.groups.act(viewer, group, () =>
      this.groups.call(
        viewer,
        group,
        'PATCH',
        this.memberPath(group, member),
        remoteMemberSchema,
        input,
      ),
    );
    return this.changed('group.remote_member_changed', viewer, group, now);
  }

  async removeMember(
    viewer: Viewer,
    name: string,
    member: string,
    expect?: MemberStatus,
  ): Promise<void> {
    const group = await this.ready(viewer, name);
    const query = expect ? `?expect=${expect}` : '';
    await this.groups.act(viewer, group, () =>
      this.groups.call(
        viewer,
        group,
        'DELETE',
        `${this.memberPath(group, member)}${query}`,
        null,
      ),
    );
    this.record('group.remote_member_removed', viewer, group);
  }

  private async changed(
    event: ActivityEvent,
    viewer: Viewer,
    group: Actor,
    member: RemoteMember,
  ): Promise<MemberView> {
    const [view] = await this.groups.memberViews([member]);
    this.record(event, viewer, group, view?.actor.id);
    // Done there, but who it is can't be read here now: as a silent server.
    if (!view) throw this.groups.unreachable(group);
    return view;
  }

  private async ready(viewer: Viewer, name: string): Promise<Actor> {
    const group = await this.groups.group(viewer, name);
    await this.writing.ready(group);
    return group;
  }

  /** A bare name means someone here, as everywhere in the app: there, by their whole address. */
  private address(handle: string): string {
    const local = this.urls.localName(handle);
    return local ? this.urls.handle(local) : handle;
  }

  private memberPath(group: Actor, member: string): string {
    return `/groups/${this.groups.slugOf(group)}/members/${encodeURIComponent(this.address(member))}`;
  }

  /** The address here of a picture the person uploaded, for that server to copy; undefined leaves it as it is. */
  private async picture(
    viewer: Viewer,
    mediaId: string | null | undefined,
    kind: 'avatar' | 'cover',
  ): Promise<SentPicture | null | undefined> {
    if (!mediaId) return mediaId === undefined ? undefined : null;
    await this.db.transaction((manager) =>
      this.media.claim(manager, viewer.actorId, [mediaId], kind),
    );
    const image = (await this.media.images([mediaId])).get(mediaId);
    return image ? { url: image.url, alt: image.altText } : null;
  }

  private record(
    event: ActivityEvent,
    viewer: Viewer,
    group: Actor,
    targetActorId?: string,
  ): void {
    this.activity.record(event, {
      userId: viewer.id ?? undefined,
      actorId: viewer.actorId,
      groupId: group.id,
      targetActorId,
    });
  }
}
