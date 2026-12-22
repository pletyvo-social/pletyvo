import { HttpStatus, Injectable } from '@nestjs/common';
import type { Actor } from '../actors/actor.entity.js';
import { ActorsService } from '../actors/actors.service.js';
import { AppException } from '../common/app.exception.js';
import {
  conversationWithSelf,
  profileNotFederated,
} from '../conversations/conversation.errors.js';
import { RemoteActors } from '../federation/remote-actors.js';
import { parseAddress } from '../instance/address.js';
import { InstanceUrls } from '../instance/instance-urls.js';
import { FollowsService } from '../follows/follows.service.js';
import { ProfilesService } from '../profiles/profiles.service.js';
import type { User } from '../users/user.entity.js';

const personNotFound = () =>
  new AppException(
    HttpStatus.NOT_FOUND,
    'PROFILE_NOT_FOUND',
    'errors.profiles.notFound',
  );

/**
 * Whom a handle names, for messages: found as the friends API finds
 * people (`FriendsService`), since anyone may write to anyone.
 */
@Injectable()
export class MessagePeople {
  constructor(
    private readonly actors: ActorsService,
    private readonly profiles: ProfilesService,
    private readonly remote: RemoteActors,
    private readonly urls: InstanceUrls,
    private readonly follows: FollowsService,
  ) {}

  /**
   * The person at `handle`, never the user themselves (`self` is the
   * refusal then). One here, by username or handle, whose profile the user
   * may see. One on another server (`@name@host`) is asked of their server
   * (`resolve`), or taken as already known here (`known`, with no wait on
   * their server).
   */
  async find(
    user: User,
    handle: string,
    mode: 'resolve' | 'known',
    self: () => AppException = conversationWithSelf,
  ): Promise<Actor> {
    const name = this.urls.localName(handle);
    if (name === null) {
      const parsed = parseAddress(handle);
      if (!parsed) throw personNotFound();
      const actor =
        mode === 'resolve'
          ? await this.remote.resolve(user, parsed.name, parsed.host)
          : await this.remote.known(parsed.name, parsed.host);
      if (actor?.type !== 'person') throw personNotFound();
      return actor;
    }
    const actor = await this.actors.findLocal(name);
    if (!actor || actor.type !== 'person') throw personNotFound();
    if (actor.id === user.actorId) throw self();
    if (!(await this.profiles.settingsIfVisible(actor.id, user)))
      throw personNotFound();
    return actor;
  }

  /**
   * Refuses `self`, a person of this server, what would reach `other`'s
   * server when `self` shows their profile to people signed in here only
   * and `other` isn't their friend: other servers see nothing of them, so
   * nobody there could tell who writes, or answer. A friend there counts
   * as signed in. Between two people of this server nothing is asked.
   */
  async mayReach(self: Actor, other: Actor): Promise<void> {
    if (!(await this.reaches(self, other))) throw profileNotFederated();
  }

  /**
   * Whether `self`, a person of this server, is someone `other`'s server
   * can see, or `other` is their friend (FederatedActors finds them for
   * their friends): what `mayReach()` refuses without, and what nothing is
   * asked of that server without, since a request signed by someone it
   * can't look up proves nothing to it.
   */
  async reaches(self: Actor, other: Actor): Promise<boolean> {
    return (
      other.domain === null ||
      (await this.profiles.settingsIfVisible(self.id, null)) !== null ||
      (await this.follows.friendship(self.id, other.id)) === 'friends'
    );
  }
}
