import type { Job } from 'bullmq';
import type { ConsumerFailures } from '../common/background-jobs.js';
import type { RemotePostPicturesData } from './remote-post-pictures.jobs.js';
import { RemotePostPicturesProcessor } from './remote-post-pictures.processor.js';
import type { RemoteWallPosts } from './remote-wall-posts.js';

describe('RemotePostPicturesProcessor', () => {
  it('copies the pictures of a post, tried again while one may still come', async () => {
    const copyPictures = vi.fn().mockResolvedValue(false);
    const processor = new RemotePostPicturesProcessor(
      { copyPictures } as unknown as RemoteWallPosts,
      { enabled: true },
      { stopped: vi.fn() } as unknown as ConsumerFailures,
    );
    const data: RemotePostPicturesData = {
      postId: 'post-1',
      revision: null,
      text: 'Hello',
      pictures: [],
      words: null,
    };
    const job = { data } as Job<RemotePostPicturesData, void>;
    await processor.process(job);
    expect(copyPictures).toHaveBeenCalledExactlyOnceWith(data);

    copyPictures.mockResolvedValue(true);
    await expect(processor.process(job)).rejects.toThrow('may still come');
  });
});
