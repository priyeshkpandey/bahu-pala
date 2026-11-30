import { describe, expect, it } from 'vitest';
import { MemorySink } from '../../src/server/metrics/sink-memory.ts';
import { MemoryStore } from '../../src/server/store/memory.ts';

describe('memory implementations', () => {
  it('round-trips reports and expires cache entries', async () => {
    const s = new MemoryStore();
    await s.putReport('a', { score: 1 });
    expect(await s.getReport('a')).toEqual({ score: 1 });
    await s.putCache('k', { body: 1 }, -1);
    expect(await s.getCache('k')).toBeUndefined();
  });

  it('sink collects rows per table and never throws', () => {
    const sink = new MemorySink();
    sink.write([{ id: '1', ts: 't', name: 'x' }]);
    sink.write([{ id: '2', ts: 't', name: 'y' }], 'review_items');
    expect(sink.rows.events).toHaveLength(1);
    expect(sink.rows.review_items).toHaveLength(1);
  });
});
