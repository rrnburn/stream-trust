import type { IPTVSource, MediaRow } from '@/context/AppContext.types';
import type { LocalEpgProgram } from './epgParser';

export const EPG_USER_AGENT = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';
type HttpResponse = { status: number; data: unknown };
export type EpgRequest = (url: string) => Promise<HttpResponse>;

/** Always clear the watchdog, including when the native bridge rejects. */
export async function withEpgTimeout<T>(promise: Promise<T>, milliseconds: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Guide request timed out')), milliseconds);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export function shortEpgUrl(source: IPTVSource, streamId: string): string {
  const url = new URL(source.url.includes('://') ? source.url : `http://${source.url}`);
  const username = source.username || url.searchParams.get('username');
  const password = source.password || url.searchParams.get('password');
  if (!username || !password) throw new Error('Xtream guide requires source credentials');
  url.pathname = `${url.pathname.replace(/\/(?:player_api|get|xmltv)\.php.*$/i, '').replace(/\/$/, '')}/player_api.php`;
  url.search = '';
  url.hash = '';
  for (const [key, value] of Object.entries({ username, password, action: 'get_short_epg', stream_id: streamId, limit: '12' })) {
    url.searchParams.set(key, value);
  }
  return url.toString();
}

function decodeText(value: unknown): string {
  if (typeof value !== 'string') return '';
  // Xtream titles/descriptions are UTF-8 base64; tolerate providers returning plain text.
  if (!value || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) return value;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(atob(value), (c) => c.charCodeAt(0)));
  } catch {
    return value;
  }
}

function timestamp(value: unknown): number {
  if (value === undefined || value === null || value === '') return NaN;
  const seconds = Number(value);
  return Number.isFinite(seconds) ? seconds * 1000 : NaN;
}

export function parseShortEpg(data: unknown, channelId: string, now = Date.now()): LocalEpgProgram[] {
  const body = typeof data === 'string' ? JSON.parse(data) : data;
  if (!body || typeof body !== 'object' || !('epg_listings' in body) || !Array.isArray(body.epg_listings)) return [];
  const seen = new Set<number>();
  return body.epg_listings.flatMap((row: Record<string, unknown>) => {
    if (!row || typeof row !== 'object') return [];
    const start = timestamp(row.start_timestamp);
    const end = timestamp(row.stop_timestamp ?? row.end_timestamp);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || end <= now || start >= now + 86400000 || seen.has(start)) return [];
    seen.add(start);
    return [{
      channel_id: channelId,
      title: decodeText(row.title) || 'Unknown',
      description: decodeText(row.description),
      start_time: new Date(start).toISOString(),
      end_time: new Date(end).toISOString(),
      category: '',
    }];
  });
}

/** Bounded requests never transfer the provider's entire XMLTV file over the bridge. */
export async function loadXtreamEpg(
  source: IPTVSource,
  rows: MediaRow[],
  request: EpgRequest,
  onProgress?: (programs: LocalEpgProgram[]) => void,
  options = { concurrency: 6, requestTimeout: 8000, budget: 120000 },
) {
  const channels = rows.filter((r) => r.source_id === source.id && r.category === 'channel').flatMap((row) => {
    const streamId = row.stream_url?.match(/\/live\/[^/]+\/[^/]+\/(\d+)(?:\.|$)/)?.[1];
    return streamId ? [{ streamId, channelId: row.tvg_id?.trim() || row.id }] : [];
  });
  if (!channels.length) throw new Error('No Xtream channels found; sync the source playlist first');
  // Validate credentials before launching workers.
  shortEpgUrl(source, channels[0].streamId);
  const deadline = Date.now() + options.budget;
  const programs: LocalEpgProgram[] = [];
  let cursor = 0;
  let completed = 0;
  let failed = 0;
  let lastProgress = 0;
  await Promise.all(Array.from({ length: Math.min(options.concurrency, channels.length) }, async () => {
    while (cursor < channels.length && Date.now() < deadline) {
      const channel = channels[cursor++];
      try {
        const response = await withEpgTimeout(request(shortEpgUrl(source, channel.streamId)), Math.min(options.requestTimeout, deadline - Date.now()));
        if (response.status < 200 || response.status >= 300) throw new Error(`HTTP ${response.status}`);
        const listings = parseShortEpg(response.data, channel.channelId);
        programs.push(...listings);
        completed++;
        if (listings.length && Date.now() - lastProgress >= 1000) {
          onProgress?.([...programs]);
          lastProgress = Date.now();
        }
      } catch {
        // Never log URLs/native errors: both may contain provider credentials.
        failed++;
      }
    }
  }));
  return { programs, completed, failed, skipped: channels.length - cursor };
}