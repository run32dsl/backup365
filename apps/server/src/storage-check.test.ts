import { describe, expect, it } from 'vitest';
import { StorageCheck, objectLockOf } from './storage-check.js';

describe('StorageCheck (issue #567)', () => {
  it('keeps a result for its lifetime, then probes again', async () => {
    let now = 0;
    let probes = 0;
    const check = new StorageCheck(
      {
        checkStorage: () => {
          probes++;
          return Promise.resolve({ conditionalWrites: { support: 'supported' } });
        },
      },
      { ttlMs: 1_000, now: () => now },
    );
    expect(await check.conditionalWrites()).toBe('supported');
    now = 999;
    expect(await check.conditionalWrites()).toBe('supported');
    expect(probes).toBe(1);
    now = 1_000;
    await check.conditionalWrites();
    expect(probes).toBe(2);
  });

  it('checks a blocked storage again as soon as a failure, to give restores back (#614)', async () => {
    let now = 0;
    let probes = 0;
    const check = new StorageCheck(
      {
        checkStorage: () => {
          probes++;
          return Promise.resolve({ conditionalWrites: { support: 'ignored' } });
        },
      },
      { ttlMs: 10_000, failureTtlMs: 500, now: () => now },
    );
    expect(await check.conditionalWrites()).toBe('ignored');
    now = 499;
    await check.conditionalWrites();
    expect(probes).toBe(1);
    now = 500;
    await check.conditionalWrites();
    expect(probes).toBe(2);
  });

  it('shares one probe between concurrent calls', async () => {
    let probes = 0;
    const check = new StorageCheck({
      checkStorage: () => {
        probes++;
        return Promise.resolve({ conditionalWrites: { support: 'supported' } });
      },
    });
    expect(await Promise.all([check.conditionalWrites(), check.conditionalWrites()])).toEqual([
      'supported',
      'supported',
    ]);
    expect(probes).toBe(1);
  });

  it('gives up on a storage that never answers, and keeps the failure a short while', async () => {
    let now = 0;
    let probes = 0;
    const check = new StorageCheck(
      {
        checkStorage: () => {
          probes++;
          return new Promise(() => undefined);
        },
      },
      { timeoutMs: 20, failureTtlMs: 500, ttlMs: 10_000, now: () => now },
    );
    expect(await check.conditionalWrites()).toBeNull();
    now = 499;
    expect(await check.conditionalWrites()).toBeNull();
    expect(probes).toBe(1);
    now = 500;
    expect(await check.conditionalWrites()).toBeNull();
    expect(probes).toBe(2);
  });
});

describe('Object Lock of the storage (issue #652)', () => {
  const supported = { support: 'supported' };

  it('reads an active lock, its length in days and its mode', () => {
    expect(
      objectLockOf(
        {
          conditionalWrites: supported,
          objectLockEnabled: true,
          defaultRetention: { mode: 'GOVERNANCE', days: 30 },
        },
        'supported',
      ),
    ).toEqual({ state: 'active', days: 30, mode: 'governance' });
    expect(
      objectLockOf(
        {
          conditionalWrites: supported,
          objectLockEnabled: true,
          defaultRetention: { mode: 'COMPLIANCE', years: 1 },
        },
        'supported',
      ),
    ).toEqual({ state: 'active', days: 365, mode: 'compliance' });
  });

  it('tells a lock without a default retention from a bucket without Object Lock', () => {
    expect(
      objectLockOf({ conditionalWrites: supported, objectLockEnabled: true }, 'supported'),
    ).toEqual({ state: 'no_retention' });
    expect(
      objectLockOf({ conditionalWrites: supported, objectLockEnabled: false }, 'supported'),
    ).toEqual({ state: 'off' });
  });

  it('does not know before the bucket exists, nor with an SDK that does not say', () => {
    // Bucket absent : le SDK répond `objectLockEnabled: false` et la sonde `not_probed`.
    expect(
      objectLockOf(
        { conditionalWrites: { support: 'not_probed' }, objectLockEnabled: false },
        'not_probed',
      ),
    ).toBeNull();
    expect(objectLockOf({ conditionalWrites: supported }, 'supported')).toBeNull();
  });

  it('keeps both answers of one probe', async () => {
    const check = new StorageCheck({
      checkStorage: () =>
        Promise.resolve({
          conditionalWrites: supported,
          objectLockEnabled: true,
          defaultRetention: { mode: 'COMPLIANCE', days: 14 },
        }),
    });
    expect(await check.state()).toEqual({
      conditionalWrites: 'supported',
      objectLock: { state: 'active', days: 14, mode: 'compliance' },
    });
  });
});
