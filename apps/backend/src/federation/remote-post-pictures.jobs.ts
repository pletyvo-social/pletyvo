import { createHash } from 'node:crypto';
import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import type { Queue } from 'bullmq';
import type { NotePicture } from './remote-note.js';

/**
 * Copies of the pictures of posts and comments other servers send. A queue
 * of its own: a worker of a version before it never takes its jobs, and
 * avatars don't wait for posts.
 */
export const REMOTE_POST_PICTURES_QUEUE = 'remote-post-pictures';

/**
 * The pictures of a post or comment as a Note brought them, and what it
 * says once it has them (`words`, RemoteNote.pictured). They are kept
 * nowhere but here. `revision` (when it was last edited, ms; null: never)
 * and `text` are what the same write stored: a post that has others since
 * isn't the one these are of. Both, as two edits may have one date.
 */
export interface RemotePostPicturesData {
  postId: string;
  revision: number | null;
  text: string;
  pictures: NotePicture[];
  words: { text: string; html: string } | null;
}

/** Queues those copies for `RemotePostPicturesProcessor`. */
@Injectable()
export class RemotePostPicturesJobs {
  private readonly logger = new Logger(RemotePostPicturesJobs.name);

  constructor(
    @InjectQueue(REMOTE_POST_PICTURES_QUEUE)
    private readonly queue: Queue<RemotePostPicturesData, void, 'post'>,
  ) {}

  /**
   * Copies a stored post's pictures here. Never throws: the post is stored
   * by then, and shows a link to them without the copies.
   */
  async add(data: RemotePostPicturesData): Promise<void> {
    const { postId, revision, text } = data;
    const said = createHash('sha256').update(text).digest('hex').slice(0, 16);
    try {
      // BullMQ refuses ':' in ids.
      await this.queue.add('post', data, {
        jobId: `post_${postId}_${revision ?? 0}_${said}`,
      });
    } catch (error) {
      this.logger.error(
        `Queueing the pictures of post ${postId} failed`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
