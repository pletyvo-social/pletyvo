import type { Repository } from 'typeorm';
import type { Clock } from '../common/clock.js';
import type { Group } from './group.entity.js';
import { MAX_TOPICS_LISTED } from './group.schemas.js';
import { GroupsService } from './groups.service.js';

describe('GroupsService.topics', () => {
  it('runs one count for requests that come while it runs, and cuts it to each limit', async () => {
    let answer!: (rows: { topic: string; count: number }[]) => void;
    const query = vi.fn(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    const unused = {} as never;
    const service = new GroupsService(
      unused,
      { query } as unknown as Repository<Group>,
      unused,
      unused,
      unused,
      unused,
      unused,
      unused,
      unused,
      { now: () => 0 } as Clock,
      unused,
      unused,
    );

    const first = service.topics({ limit: 2 });
    const second = service.topics({ limit: 1 });
    expect(query).toHaveBeenCalledOnce();
    expect(query).toHaveBeenCalledWith(expect.stringContaining('unnest'), [
      MAX_TOPICS_LISTED,
    ]);

    answer([
      { topic: 'кіно', count: 4 },
      { topic: 'шиття', count: 2 },
      { topic: 'kyiv', count: 1 },
    ]);
    expect(await first).toEqual({
      items: [
        { topic: 'кіно', groups: 4 },
        { topic: 'шиття', groups: 2 },
      ],
    });
    expect(await second).toEqual({ items: [{ topic: 'кіно', groups: 4 }] });
  });
});
