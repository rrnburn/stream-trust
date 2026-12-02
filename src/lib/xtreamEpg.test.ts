import { describe, expect, it, vi } from 'vitest';
import { loadXtreamEpg, parseShortEpg, shortEpgUrl, withEpgTimeout } from './xtreamEpg';
import type { IPTVSource, MediaRow } from '@/context/AppContext.types';

const source: IPTVSource = {
  id: 'source-1', name: 'Test', type: 'xtream', url: 'https://example.test/player_api.php',
  username: 'test user', password: 'test&pass', created_at: '',
};
const now = Date.UTC(2026, 11, 2, 22);
const listing = {
  title: btoa('Evening News'), description: btoa('Headlines'),
  start_timestamp: String(now / 1000 - 600), stop_timestamp: String(now / 1000 + 1200),
};
const channel = (id: string): MediaRow => ({
  id: `channel-${id}`, source_id: source.id, title: 'Test channel', category: 'channel',
  stream_url: `https://example.test/live/user/password/${id}.m3u8`, tvg_id: `guide-${id}`,
});

describe('Xtream JSON guide', () => {
  it('uses get_short_epg with the original HTTPS protocol, stream ID and encoded credentials', () => {
    const url = new URL(shortEpgUrl(source, '42'));
    expect(url.protocol).toBe('https:');
    expect(url.pathname).toBe('/player_api.php');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      username: 'test user', password: 'test&pass', action: 'get_short_epg', stream_id: '42', limit: '12',
    });
  });

  it('preserves HTTP and reads credentials from an existing source URL', () => {
    const url = new URL(shortEpgUrl({ ...source, username: undefined, password: undefined,
      url: 'http://example.test/get.php?username=user&password=pass' }, '9'));
    expect(url.protocol).toBe('http:');
    expect(url.searchParams.get('username')).toBe('user');
    expect(url.pathname).toBe('/player_api.php');
  });

  it('decodes text, converts epoch seconds and matches the stored channel ID', () => {
    expect(parseShortEpg({ epg_listings: [listing] }, 'stored-tvg-id', now)).toEqual([{
      channel_id: 'stored-tvg-id', title: 'Evening News', description: 'Headlines', category: '',
      start_time: '2026-12-02T21:50:00.000Z', end_time: '2026-12-02T22:20:00.000Z',
    }]);
  });

  it('decodes UTF-8 base64 titles without corrupting accents', () => {
    const title = btoa(String.fromCharCode(...new TextEncoder().encode('Café')));
    expect(parseShortEpg({ epg_listings: [{ ...listing, title }] }, '42', now)[0]?.title).toBe('Café');
  });

  it('drops duplicate, expired, invalid and beyond-24-hour entries', () => {
    const data = { epg_listings: [listing, listing,
      { ...listing, stop_timestamp: now / 1000 - 1 },
      { ...listing, start_timestamp: 'invalid' },
      { ...listing, start_timestamp: now / 1000 + 86400, stop_timestamp: now / 1000 + 90000 },
    ] };
    expect(parseShortEpg(JSON.stringify(data), '42', now)).toHaveLength(1);
  });

  it('tolerates empty listings and plain-text titles', () => {
    expect(parseShortEpg({ epg_listings: [] }, '42', now)).toEqual([]);
    expect(parseShortEpg({ epg_listings: [{ ...listing, title: 'Plain title!' }] }, '42', now)[0]?.title).toBe('Plain title!');
  });

  it('requests only this source live channels, never XMLTV, retaining successful results after failure', async () => {
    const current = { ...listing, start_timestamp: Date.now() / 1000 - 60, stop_timestamp: Date.now() / 1000 + 600 };
    const request = vi.fn(async (url: string) => {
      if (new URL(url).searchParams.get('stream_id') === '2') throw new Error('network failure');
      return { status: 200, data: { epg_listings: [current] } };
    });
    const progress = vi.fn();
    const result = await loadXtreamEpg(source, [channel('1'), channel('2'),
      { ...channel('3'), source_id: 'other-source' }, { ...channel('4'), category: 'movie' }], request, progress);
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls.every(([url]) => new URL(url).searchParams.get('action') === 'get_short_epg')).toBe(true);
    expect(result).toMatchObject({ completed: 1, failed: 1, skipped: 0 });
    expect(result.programs[0]?.channel_id).toBe('guide-1');
    expect(progress).toHaveBeenCalled();
  });

  it('uses the media ID when the provider omits tvg-id', async () => {
    const current = { ...listing, start_timestamp: Date.now() / 1000 - 60, stop_timestamp: Date.now() / 1000 + 600 };
    const result = await loadXtreamEpg(source, [{ ...channel('1'), tvg_id: null }], async () => ({
      status: 200, data: { epg_listings: [current] },
    }));
    expect(result.programs[0]?.channel_id).toBe('channel-1');
  });

  it('limits concurrent requests and treats HTTP errors as failures', async () => {
    let active = 0;
    let peak = 0;
    const result = await loadXtreamEpg(source, ['1', '2', '3', '4'].map(channel), async () => {
      peak = Math.max(peak, ++active);
      await new Promise((r) => setTimeout(r, 1));
      active--;
      return { status: 403, data: {} };
    }, undefined, { concurrency: 2, requestTimeout: 100, budget: 1000 });
    expect(peak).toBe(2);
    expect(result.failed).toBe(4);
  });

  it('terminates a stalled bridge request and clears its watchdog', async () => {
    vi.useFakeTimers();
    try {
      const outcome = expect(withEpgTimeout(new Promise(() => {}), 8000)).rejects.toThrow('Guide request timed out');
      await vi.advanceTimersByTimeAsync(8000);
      await outcome;
      expect(vi.getTimerCount()).toBe(0);
      await expect(withEpgTimeout(Promise.resolve('ok'), 8000)).resolves.toBe('ok');
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });

  it('ends the overall loading budget even if the bridge never returns', async () => {
    vi.useFakeTimers();
    try {
      const pending = loadXtreamEpg(source, ['1', '2', '3'].map(channel), () => new Promise(() => {}),
        undefined, { concurrency: 1, requestTimeout: 8000, budget: 1000 });
      await vi.advanceTimersByTimeAsync(1000);
      expect(await pending).toMatchObject({ failed: 1, skipped: 2, programs: [] });
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });
});