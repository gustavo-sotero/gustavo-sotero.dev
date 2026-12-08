import { QUEUE_NAMES } from '@portfolio/shared/constants/queues';
import { describe, expect, it, vi } from 'vitest';

type Recorded = {
  name: string;
  opts: { defaultJobOptions?: { removeOnFail?: unknown } };
};

// `vi.mock` is hoisted above module-level declarations, so the recorder must be
// created through `vi.hoisted` or the factory hits the temporal dead zone.
const { calls } = vi.hoisted(() => ({ calls: [] as Recorded[] }));

vi.mock('bullmq', () => ({
  Queue: class {
    constructor(name: string, opts: Recorded['opts']) {
      calls.push({ name, opts });
    }
  },
  QueueEvents: class {},
  Worker: class {},
}));

vi.mock('../config/logger', () => ({
  getLogger: () => ({
    info: vi.fn(),
    error: vi.fn(),
  }),
}));

import './queues';

describe('queue failure retention', () => {
  it('bounds failed telegram and image jobs', () => {
    const telegram = calls.find((call) => call.name === QUEUE_NAMES.TELEGRAM_NOTIFICATIONS)?.opts;
    expect(telegram?.defaultJobOptions?.removeOnFail).toEqual({ count: 500 });

    const image = calls.find((call) => call.name === QUEUE_NAMES.IMAGE_OPTIMIZE)?.opts;
    expect(image?.defaultJobOptions?.removeOnFail).toEqual({ count: 200 });
  });

  it('keeps failure retention bounded but non-zero for every producing queue', () => {
    const producingQueues = calls.filter((call) => call.opts.defaultJobOptions);
    expect(producingQueues.length).toBeGreaterThan(0);

    for (const { name, opts } of producingQueues) {
      const removeOnFail = opts.defaultJobOptions?.removeOnFail;
      if (removeOnFail === undefined) continue;

      expect(removeOnFail, `${name} must bound failed jobs`).not.toBe(false);
      expect(removeOnFail, `${name} must keep at least one failed job`).not.toEqual({ count: 0 });
    }
  });
});
