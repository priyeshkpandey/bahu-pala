import { describe, expect, it } from 'vitest';
import { createRegistryClient } from '../../src/server/integrations/registries.ts';
import { ipHash } from '../../src/server/ratelimit.ts';
import { MemoryStore } from '../../src/server/store/memory.ts';
import { fakeNet, json } from './fakes.ts';

describe('registry client', () => {
  it('detects nonexistent packages, new packages and caches results', async () => {
    const net = fakeNet();
    net.registry.set('registry.npmjs.org/ghost', () => json({}, { status: 404 }));
    const fresh = {
      name: 'fresh',
      versions: { '1.0.0': {} },
      time: { created: '2026-11-25T00:00:00Z' },
    };
    net.registry.set('registry.npmjs.org/fresh', () => json(fresh));
    net.registry.set('api.npmjs.org/downloads/point/last-week/fresh', () =>
      json({ downloads: 12 }),
    );
    net.registry.set('pypi.org/pypi/real-pkg/json', () =>
      json({ releases: { '1.0': [{ upload_time_iso_8601: '2020-01-01T00:00:00Z' }] } }),
    );
    net.registry.set('crates.io/api/v1/crates/serde', () =>
      json({ crate: { created_at: '2014-01-01T00:00:00Z', recent_downloads: 13000 } }),
    );
    net.registry.set('proxy.golang.org/github.com/pkg/errors/@latest', () =>
      json({ Version: 'v0.9.1' }),
    );
    const reg = createRegistryClient({ store: new MemoryStore(), fetchImpl: net.fetch });
    const out = await reg.lookup([
      { ecosystem: 'npm', name: 'ghost' },
      { ecosystem: 'npm', name: 'fresh' },
      { ecosystem: 'pypi', name: 'real-pkg' },
      { ecosystem: 'crates', name: 'serde' },
      { ecosystem: 'go', name: 'github.com/pkg/errors' },
    ]);
    expect(out['npm:ghost']).toEqual({ exists: false });
    expect(out['npm:fresh']).toMatchObject({
      exists: true,
      createdAt: '2026-11-25T00:00:00Z',
      weeklyDownloads: 12,
    });
    expect(out['pypi:real-pkg']).toMatchObject({ exists: true, createdAt: '2020-01-01T00:00:00Z' });
    expect(out['crates:serde']).toMatchObject({ exists: true, weeklyDownloads: 1000 });
    expect(out['go:github.com/pkg/errors']).toEqual({ exists: true });
    const calls = net.calls.length;
    await reg.lookup([{ ecosystem: 'npm', name: 'ghost' }]);
    expect(net.calls.length).toBe(calls); // 24 h cache
  });

  it('degrades to unknown on timeout, 5xx and invalid names, without fetching', async () => {
    const net = fakeNet();
    net.registry.set('registry.npmjs.org/slow', () => new Promise<Response>(() => {}));
    net.registry.set('registry.npmjs.org/broken', () => new Response('x', { status: 503 }));
    const reg = createRegistryClient({
      store: new MemoryStore(),
      fetchImpl: net.fetch,
      timeoutMs: 50,
    });
    const t0 = Date.now();
    const out = await reg.lookup([
      { ecosystem: 'npm', name: 'slow' },
      { ecosystem: 'npm', name: 'broken' },
      { ecosystem: 'npm', name: '../../etc/passwd' },
      { ecosystem: 'go', name: 'evil.com/../x' },
    ]);
    expect(Object.values(out).every((r) => r.exists === 'unknown')).toBe(true);
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(net.calls.some((c) => c.includes('passwd') || c.includes('evil.com'))).toBe(false);
  });
});

describe('ipHash', () => {
  it('is stable within a day, changes across days and with the pepper', () => {
    const d1 = Date.parse('2026-11-30T01:00:00Z');
    expect(ipHash('1.2.3.4', d1, 'p')).toBe(ipHash('1.2.3.4', d1 + 3600_000, 'p'));
    expect(ipHash('1.2.3.4', d1, 'p')).not.toBe(ipHash('1.2.3.4', d1 + 86_400_000, 'p'));
    expect(ipHash('1.2.3.4', d1, 'p')).not.toBe(ipHash('1.2.3.4', d1, 'q'));
    expect(ipHash('1.2.3.4', d1, 'p')).not.toContain('1.2.3.4');
  });
});
