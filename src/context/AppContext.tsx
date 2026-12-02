import { isHeadingPlaceholder } from '@/lib/headingFilter';
/* @jsxRuntime classic */
/* @jsx React.createElement */
/* eslint-disable react-refresh/only-export-components */
import React, { createContext, useContext, useState, useEffect, useCallback, useMemo, useRef, ReactNode } from 'react';
import { isNativePlatform } from '@/lib/platform';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from './AuthContext';
import { toast } from 'sonner';
import { logger } from '@/lib/logger';
import type { IPTVSource, MediaItem, EpgProgram, SourceRow, MediaRow, WatchHistoryEntry } from './AppContext.types';
// Lazy imports for native-only modules (SQLite crashes on web at module load)
const getLocalDb = () => import('@/lib/localDb');
const getEpgParser = () => import('@/lib/epgParser');
const getPlaylistParser = () => import('@/lib/playlistParser');

export type { IPTVSource, MediaItem, WatchHistoryEntry };

export interface ResumeInfo {
  position: number;     // seconds
  duration: number;     // seconds (0 if unknown)
  progress: number;     // 0..1
  finished: boolean;
  lastEpisodeId?: string; // for series — id used to play the last episode
}

interface AppState {
  sources: IPTVSource[];
  favorites: string[];
  watchHistory: WatchHistoryEntry[];
  addSource: (source: Omit<IPTVSource, 'id' | 'created_at'>) => Promise<void>;
  updateSource: (id: string, fields: Partial<Omit<IPTVSource, 'id' | 'created_at'>>) => Promise<void>;
  removeSource: (id: string) => Promise<void>;
  toggleFavorite: (id: string) => Promise<void>;
  isFavorite: (id: string) => boolean;
  /**
   * Save playback progress.
   * @param mediaId  Stable media id (for series episodes use the episode id, not the parent series id)
   * @param progress 0..1 fraction watched
   * @param positionSeconds Current playhead in seconds
   * @param durationSeconds Total length in seconds (0 when unknown / live)
   * @param parentSeriesId Optional parent series id, so we can remember "last episode of this series"
   */
  addToHistory: (
    mediaId: string,
    progress: number,
    positionSeconds?: number,
    durationSeconds?: number,
    parentSeriesId?: string,
  ) => Promise<void>;
  getResume: (mediaId: string) => ResumeInfo | null;
  clearResume: (mediaId: string) => Promise<void>;
  loadingSources: boolean;
  isAppReady: boolean;
  parsedMedia: MediaItem[];
  parsePlaylist: (source: IPTVSource) => Promise<void>;
  parsingPlaylist: boolean;
  epgPrograms: EpgProgram[];
  parseEpg: (source: IPTVSource) => Promise<void>;
  parsingEpg: boolean;
}

const AppContext = createContext<AppState | null>(null);

export const useAppContext = () => {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useAppContext must be used within AppProvider');
  return ctx;
};

export const useMedia = () => {
  const { parsedMedia } = useAppContext();
  return useMemo(() => parsedMedia.filter((m) => !isHeadingPlaceholder(m.title)), [parsedMedia]);
};

// ══════════════════════════════════════════════
// LOCAL (SQLite) provider — used on native builds
// ══════════════════════════════════════════════

const LocalAppProvider = ({ children }: { children: ReactNode }) => {
  const [sources, setSources] = useState<IPTVSource[]>([]);
  const [favorites, setFavorites] = useState<string[]>([]);
  const [watchHistory, setWatchHistory] = useState<WatchHistoryEntry[]>([]);
  // Map of seriesId -> last episode media_id played
  const [seriesLastEpisode, setSeriesLastEpisode] = useState<Record<string, string>>({});
  const [loadingSources, setLoadingSources] = useState(true);
  const [isAppReady, setIsAppReady] = useState(false);
  const [parsedMedia, setParsedMedia] = useState<MediaItem[]>([]);
  const [parsingPlaylist, setParsingPlaylist] = useState(false);
  const [epgPrograms, setEpgPrograms] = useState<EpgProgram[]>([]);
  const [parsingEpg, setParsingEpg] = useState(false);
  const [autoEpgUrl, setAutoEpgUrl] = useState<string>('');
  const parseEpgRef = useRef<((s: IPTVSource) => Promise<void>) | null>(null);
  const epgBusyRef = useRef(false);

  const reload = useCallback(async () => {
    setLoadingSources(true);
    try {
      const db = await getLocalDb();
      await db.initLocalDb();
      // NOTE: parsed media (often 40k+ rows) is NOT loaded into memory here —
      // pages query the local DB directly. Loading it all froze phones.
      const [s, f, h, epg] = await Promise.all([
        db.getSources(),
        db.getFavorites(),
        db.getWatchHistory(),
        db.getEpgPrograms(),
      ]);
      setSources(
        s.map((r: SourceRow) => ({
          id: r.id,
          name: r.name,
          type: r.type as IPTVSource['type'],
          url: r.url,
          username: r.username || undefined,
          password: r.password || undefined,
          epg_url: r.epg_url || undefined,
          created_at: r.created_at,
        })),
      );
      setFavorites(f);
      setWatchHistory(h);
      setEpgPrograms(epg);
    } catch (e) {
      logger.error('AppContext', 'Local DB load error', { error: String(e) });
    }
    setLoadingSources(false);

    // Load media after the UI is ready so startup doesn't freeze.
    try {
      await new Promise((r) => setTimeout(r, 50));
      const db = await getLocalDb();
      const rows = (await db.getParsedMedia()) as MediaRow[];
      const toItem = (row: MediaRow): MediaItem => ({
          id: row.id,
          title: row.title,
          poster: row.poster || '',
          category: row.category as MediaItem['category'],
          genre: row.genre || 'Uncategorized',
          description: '',
          sourceId: row.source_id,
          streamUrl: row.stream_url || '',
          group: row.group_name || undefined,
          tvgId: row.tvg_id || undefined,
        });
      // Show the first slice immediately, then hydrate the rest in idle chunks
      const FIRST = 300;
      setParsedMedia(rows.slice(0, FIRST).map(toItem));
      setIsAppReady(true);
      if (rows.length > FIRST) {
        const idle = (cb: () => void) =>
          (window as any).requestIdleCallback ? (window as any).requestIdleCallback(cb, { timeout: 500 }) : setTimeout(cb, 16);
        await new Promise<void>((resolve) => idle(() => { setParsedMedia(rows.map(toItem)); resolve(); }));
      }
      logger.info('AppContext', `Loaded ${rows.length} media items from local DB`);
    } catch (e) {
      logger.error('AppContext', 'Local media load error', { error: String(e) });
    } finally {
      // Empty libraries and failed loads must still let users reach Sources/Logs.
      setIsAppReady(true);
    }
  }, []);

  useEffect(() => {
    reload();
  }, [reload]);

  const addSource = async (source: Omit<IPTVSource, 'id' | 'created_at'>) => {
    const db = await getLocalDb();
    await db.addSourceLocal(source);
    await reload();
  };

  const updateSource = async (id: string, fields: Partial<Omit<IPTVSource, 'id' | 'created_at'>>) => {
    const db = await getLocalDb();
    await db.updateSourceLocal(id, fields);
    await reload();
  };

  const removeSource = async (id: string) => {
    const db = await getLocalDb();
    await db.removeSourceLocal(id);
    await reload();
  };

  const toggleFavorite = async (mediaId: string) => {
    const db = await getLocalDb();
    await db.toggleFavoriteLocal(mediaId);
    const f = await db.getFavorites();
    setFavorites(f);
  };

  const isFavorite = (id: string) => favorites.includes(id);

  // Persisted "last episode of series" map (lives in localStorage on native)
  useEffect(() => {
    try {
      const raw = localStorage.getItem('series_last_episode');
      if (raw) setSeriesLastEpisode(JSON.parse(raw));
    } catch {
      /* ignore */
    }
  }, []);

  const persistSeriesLastEp = (next: Record<string, string>) => {
    setSeriesLastEpisode(next);
    try {
      localStorage.setItem('series_last_episode', JSON.stringify(next));
    } catch {
      /* ignore */
    }
  };

  const addToHistory = async (
    mediaId: string,
    progress: number,
    positionSeconds = 0,
    durationSeconds = 0,
    parentSeriesId?: string,
  ) => {
    const db = await getLocalDb();
    await db.addToHistoryLocal(mediaId, progress, positionSeconds, durationSeconds);
    if (parentSeriesId) {
      persistSeriesLastEp({ ...seriesLastEpisode, [parentSeriesId]: mediaId });
    }
    const h = await db.getWatchHistory();
    setWatchHistory(h);
  };

  const getResume = (mediaId: string): ResumeInfo | null => {
    const entry = watchHistory.find((h) => h.id === mediaId);
    const lastEpisodeId = seriesLastEpisode[mediaId];
    if (!entry && !lastEpisodeId) return null;
    return {
      position: entry?.position ?? 0,
      duration: entry?.duration ?? 0,
      progress: entry?.progress ?? 0,
      finished: entry?.finished ?? false,
      lastEpisodeId,
    };
  };

  const clearResume = async (mediaId: string) => {
    const db = await getLocalDb();
    await db.addToHistoryLocal(mediaId, 0, 0, 0);
    const h = await db.getWatchHistory();
    setWatchHistory(h);
  };

  const parsePlaylist = async (source: IPTVSource) => {
    setParsingPlaylist(true);
    try {
      const { parsePlaylistLocally } = await getPlaylistParser();
      const db = await getLocalDb();
      const result = await parsePlaylistLocally(
        source.url,
        source.type as 'm3u' | 'xtream',
        source.username,
        source.password,
      );
      if (result.items.length > 0) {
        setAutoEpgUrl(result.epgUrl);
        if (result.epgUrl && !source.epg_url) {
          try {
            await db.updateSourceLocal(source.id, { epg_url: result.epgUrl });
            source = { ...source, epg_url: result.epgUrl };
          } catch (err) {
            logger.warn('EPG', 'Failed to persist auto EPG URL', { error: String(err) });
          }
        }
        await db.insertParsedMedia(
          source.id,
          result.items.map((i) => ({
            ...i,
            sourceName: source.name,
          })),
        );
        // JSON EPG needs the channel stream IDs to be saved first.
        if (source.type === 'xtream' || source.epg_url) {
          const s = source;
          setTimeout(() => { void parseEpgRef.current?.(s); }, 1500);
        }
        const parts = [];
        if (result.channels) parts.push(`${result.channels} channels`);
        if (result.movies) parts.push(`${result.movies} movies`);
        if (result.series) parts.push(`${result.series} series`);
        toast.success(`Parsed ${result.total} items (${parts.join(', ')}) from ${source.name}`);
        logger.info('AppContext', `Parsed ${result.total} items from ${source.name}`, {
          channels: result.channels,
          movies: result.movies,
          series: result.series,
        });
        await reload();
      } else {
        toast.info('No items found in playlist');
      }
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : 'Unknown';
      logger.error('AppContext', `Failed to parse playlist: ${message}`, { source: source.name });
      toast.error(`Failed to parse: ${message}`);
    }
    setParsingPlaylist(false);
  };

  const parseEpg = async (source: IPTVSource) => {
    const url = source.epg_url || autoEpgUrl;
    if (epgBusyRef.current) return;
    if (source.type !== 'xtream' && !url) {
      toast.error('No EPG URL available for this source');
      return;
    }

    epgBusyRef.current = true;
    setParsingEpg(true);
    try {
      const db = await getLocalDb();
      const { CapacitorHttp } = await import('@capacitor/core');
      const { EPG_USER_AGENT, loadXtreamEpg, withEpgTimeout } = await import('@/lib/xtreamEpg');
      if (source.type === 'xtream') {
        logger.info('EPG', 'Loading Xtream JSON guide', { sourceId: source.id });
        const cached = await db.getEpgPrograms();
        const merge = (programs: import('@/lib/epgParser').LocalEpgProgram[]) => {
          const updated = new Set(programs.map((p) => p.channel_id));
          return [
            ...cached.filter((p: EpgProgram) => p.source_id !== source.id || !updated.has(p.channel_id)),
            ...programs.map((p) => ({ ...p, source_id: source.id })),
          ];
        };
        let lastPaint = 0;
        const result = await loadXtreamEpg(source, await db.getSourceChannels(source.id), (requestUrl) =>
          CapacitorHttp.request({
            method: 'GET', url: requestUrl, responseType: 'json',
            headers: { 'User-Agent': EPG_USER_AGENT, Accept: 'application/json' },
            connectTimeout: 5000, readTimeout: 8000,
          }), (programs) => {
            if (Date.now() - lastPaint > 1000) {
              setEpgPrograms(merge(programs));
              lastPaint = Date.now();
            }
          });
        logger.info('EPG', 'Xtream JSON guide finished', {
          programs: result.programs.length, completed: result.completed, failed: result.failed, skipped: result.skipped,
        });
        if (!result.programs.length) {
          if (result.failed || result.skipped) throw new Error('Guide requests failed or timed out; existing guide retained');
          toast.info('Provider returned no upcoming programs');
          return;
        }
        // Retain cached listings for channels that failed or were not reached.
        const merged = merge(result.programs).filter((p) => p.source_id === source.id);
        await db.replaceEpgPrograms(source.id, merged.map((p) => ({ ...p, description: p.description || '', category: '' })));
        setEpgPrograms(await db.getEpgPrograms());
        if (result.failed || result.skipped) toast.info(`Loaded ${result.programs.length} programs; some channels are unavailable`);
        else toast.success(`Loaded ${result.programs.length} programs`);
        return;
      }
      const { parseXmlTvLocal } = await getEpgParser();
      logger.info('EPG', 'Downloading XMLTV guide', { sourceId: source.id });

      // Native HTTP avoids WebView CORS / cleartext blocks on provider EPG URLs.
      const httpPromise = CapacitorHttp.request({
        method: 'GET',
        url,
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
          Accept: '*/*',
        },
        responseType: 'text',
        connectTimeout: 20000,
        readTimeout: 30000,
      });

      const res = await withEpgTimeout(httpPromise, 30000);

      if (res.status >= 400) throw new Error(`HTTP ${res.status}`);

      let xml = typeof res.data === 'string' ? res.data : String(res.data ?? '');
      const maxSize = 15 * 1024 * 1024;
      if (xml.length > maxSize) {
        throw new Error('XMLTV guide exceeds the 15MB mobile limit. Use a smaller guide or an Xtream source.');
      }
      logger.info('EPG', `Downloaded EPG file: ${(xml.length / 1024).toFixed(1)} KB`);

      // Parse in chunks to avoid blocking UI
      toast.info('Parsing EPG data...');

      // Use setTimeout to yield to UI thread multiple times during parsing
      await new Promise((resolve) => setTimeout(resolve, 600));

      // Only keep listings for channels in this playlist — big provider guides
      // cover thousands of channels and would otherwise flood storage.
      let allowed: Set<string> | undefined;
      try {
        const { getChannelTvgIds } = await import('@/lib/localDb');
        allowed = await getChannelTvgIds();
      } catch {
        allowed = undefined;
      }
      let programs = parseXmlTvLocal(xml, allowed);
      // If ids don't line up with the playlist at all, fall back to everything.
      if (programs.length === 0 && allowed && allowed.size > 0) programs = parseXmlTvLocal(xml);
      logger.info('EPG', `Parsed ${programs.length} programs from XML`, { channelFilter: allowed?.size ?? 0 });

      // Clear XML from memory immediately after parsing
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      xml = null as any;

      if (programs.length > 0) {
        toast.info(`Saving ${programs.length} programs...`);

        // Yield to UI thread before heavy database operation
        await new Promise((resolve) => setTimeout(resolve, 500));

        await db.replaceEpgPrograms(source.id, programs);

        const epg = await db.getEpgPrograms();
        setEpgPrograms(epg);
        const channels = new Set(programs.map((p) => p.channel_id)).size;

        // Debug: Log first 10 unique EPG channel IDs for matching verification
        const uniqueChannelIds = [...new Set(programs.map((p) => p.channel_id))].slice(0, 10);
        logger.info('EPG', `📺 Parsed ${programs.length} programs from ${channels} unique channel IDs`);
        logger.info('EPG', '📺 EPG Channel IDs (first 10)', { channelIds: uniqueChannelIds });
        
        // Debug: Sample a few programs to see their structure
        const samplePrograms = programs.slice(0, 3).map((p) => ({
          channel_id: p.channel_id,
          title: p.title,
          start: p.start_time,
        }));
        logger.info('EPG', '📺 Sample programs', { samples: samplePrograms });


        toast.success(`Loaded ${programs.length} programs for ${channels} channels`);
      } else {
        toast.info('No programs found in EPG data');
      }
    } catch (e: unknown) {
      logger.error('EPG', 'Parse error', { error: String(e) });
      if (e instanceof Error && e.name === 'AbortError') {
        toast.error('EPG download timeout - file too large or slow connection');
      } else {
        const message = e instanceof Error ? e.message : 'Unknown error';
        toast.error(`Failed to parse EPG: ${message}`);
      }
    } finally {
      epgBusyRef.current = false;
      setParsingEpg(false);
    }
  };
  parseEpgRef.current = parseEpg;

  return (
    <AppContext.Provider
      value={{
        sources,
        favorites,
        watchHistory,
        addSource,
        updateSource,
        removeSource,
        toggleFavorite,
        isFavorite,
        addToHistory,
        getResume,
        clearResume,
        loadingSources,
        isAppReady,
        parsedMedia,
        parsePlaylist,
        parsingPlaylist,
        epgPrograms,
        parseEpg,
        parsingEpg,
      }}
    >
      {children}
    </AppContext.Provider>
  );
};

// ══════════════════════════════════════════════
// CLOUD (Supabase) provider — used on web
// ══════════════════════════════════════════════

const CloudAppProvider = ({ children }: { children: ReactNode }) => {
  const { user } = useAuth();
  const [sources, setSources] = useState<IPTVSource[]>([]);
  const [favorites, setFavorites] = useState<string[]>([]);
  const [watchHistory, setWatchHistory] = useState<WatchHistoryEntry[]>([]);
  const [seriesLastEpisode, setSeriesLastEpisode] = useState<Record<string, string>>({});
  const [loadingSources, setLoadingSources] = useState(false);
  const [isAppReady, setIsAppReady] = useState(false);
  const [parsedMedia, setParsedMedia] = useState<MediaItem[]>([]);
  const [parsingPlaylist, setParsingPlaylist] = useState(false);
  const [epgPrograms, setEpgPrograms] = useState<EpgProgram[]>([]);
  const [parsingEpg, setParsingEpg] = useState(false);

  const loadSources = useCallback(async () => {
    if (!user) {
      setSources([]);
      return;
    }
    setLoadingSources(true);
    const { data } = await supabase.from('iptv_sources').select('*').order('created_at', { ascending: false });
    setSources((data as IPTVSource[]) || []);
    setLoadingSources(false);
  }, [user]);

  const loadFavorites = useCallback(async () => {
    if (!user) {
      setFavorites([]);
      return;
    }
    const { data } = await supabase.from('favorites').select('media_id');
    setFavorites(data?.map((f) => f.media_id) || []);
  }, [user]);

  const loadHistory = useCallback(async () => {
    if (!user) {
      setWatchHistory([]);
      return;
    }
    const { data } = await supabase
      .from('watch_history')
      .select('media_id, progress, position_seconds, duration_seconds, watched_at')
      .order('watched_at', { ascending: false })
      .limit(100);
    setWatchHistory(
      data?.map((h) => ({
        id: h.media_id,
        progress: h.progress || 0,
        position: h.position_seconds || 0,
        duration: h.duration_seconds || 0,
        finished: (h.progress || 0) >= 0.95,
        timestamp: h.watched_at,
      })) || [],
    );
  }, [user]);

  const loadParsedMedia = useCallback(async () => {
    if (!user) {
      setParsedMedia([]);
      return;
    }
    let allData: MediaRow[] = [];
    let from = 0;
    const pageSize = 1000;
    while (true) {
      const { data: page } = await supabase
        .from('parsed_media')
        .select('*')
        .order('title', { ascending: true })
        .range(from, from + pageSize - 1);
      if (!page || page.length === 0) break;
      allData = allData.concat(page as MediaRow[]);
      if (page.length < pageSize) break;
      from += pageSize;
    }
    if (allData.length) {
      setParsedMedia(
        allData.map((row: MediaRow) => ({
          id: row.id,
          title: row.title,
          poster: row.poster || '',
          category: row.category as MediaItem['category'],
          genre: row.genre || 'Uncategorized',
          description: row.description || '',
          sourceId: row.source_id,
          streamUrl: row.stream_url || '',
          group: row.group_name || undefined,
          tvgId: row.tvg_id || undefined,
        })),
      );
    }
  }, [user]);

  useEffect(() => {
    let active = true;
    void Promise.allSettled([
      loadSources(), loadFavorites(), loadHistory(), loadParsedMedia(),
    ]).then(() => {
      if (active) setIsAppReady(true);
    });
    return () => { active = false; };
  }, [loadSources, loadFavorites, loadHistory, loadParsedMedia]);

  const addSource = async (source: Omit<IPTVSource, 'id' | 'created_at'>) => {
    if (!user) return;
    await supabase.from('iptv_sources').insert({
      user_id: user.id,
      name: source.name,
      type: source.type,
      url: source.url,
      username: source.username || null,
      password: source.password || null,
      epg_url: source.epg_url || null,
    });
    await loadSources();
  };

  const updateSource = async (id: string, fields: Partial<Omit<IPTVSource, 'id' | 'created_at'>>) => {
    if (!user) return;
    await supabase
      .from('iptv_sources')
      .update({
        ...(fields.name !== undefined && { name: fields.name }),
        ...(fields.url !== undefined && { url: fields.url }),
        ...(fields.username !== undefined && { username: fields.username || null }),
        ...(fields.password !== undefined && { password: fields.password || null }),
        ...(fields.epg_url !== undefined && { epg_url: fields.epg_url || null }),
      })
      .eq('id', id);
    await loadSources();
  };

  const removeSource = async (id: string) => {
    await supabase.from('iptv_sources').delete().eq('id', id);
    await loadSources();
    await loadParsedMedia();
  };

  const toggleFavorite = async (mediaId: string) => {
    if (!user) return;
    if (favorites.includes(mediaId)) {
      await supabase.from('favorites').delete().eq('user_id', user.id).eq('media_id', mediaId);
    } else {
      await supabase.from('favorites').insert({ user_id: user.id, media_id: mediaId });
    }
    await loadFavorites();
  };

  const isFavorite = (id: string) => favorites.includes(id);

  // Persisted "last episode of series" map
  useEffect(() => {
    try {
      const raw = localStorage.getItem(`series_last_episode:${user?.id || 'anon'}`);
      if (raw) setSeriesLastEpisode(JSON.parse(raw));
      else setSeriesLastEpisode({});
    } catch {
      /* ignore */
    }
  }, [user?.id]);

  const persistSeriesLastEp = (next: Record<string, string>) => {
    setSeriesLastEpisode(next);
    try {
      localStorage.setItem(`series_last_episode:${user?.id || 'anon'}`, JSON.stringify(next));
    } catch {
      /* ignore */
    }
  };

  const addToHistory = async (
    mediaId: string,
    progress: number,
    positionSeconds = 0,
    durationSeconds = 0,
    parentSeriesId?: string,
  ) => {
    if (!user) return;
    // Upsert keyed on (user_id, media_id)
    await supabase.from('watch_history').upsert(
      {
        user_id: user.id,
        media_id: mediaId,
        progress,
        position_seconds: positionSeconds,
        duration_seconds: durationSeconds,
      },
      { onConflict: 'user_id,media_id' },
    );
    if (parentSeriesId) {
      persistSeriesLastEp({ ...seriesLastEpisode, [parentSeriesId]: mediaId });
    }
    await loadHistory();
  };

  const getResume = (mediaId: string): ResumeInfo | null => {
    const entry = watchHistory.find((h) => h.id === mediaId);
    const lastEpisodeId = seriesLastEpisode[mediaId];
    if (!entry && !lastEpisodeId) return null;
    return {
      position: entry?.position ?? 0,
      duration: entry?.duration ?? 0,
      progress: entry?.progress ?? 0,
      finished: entry?.finished ?? false,
      lastEpisodeId,
    };
  };

  const clearResume = async (mediaId: string) => {
    if (!user) return;
    await supabase
      .from('watch_history')
      .upsert(
        { user_id: user.id, media_id: mediaId, progress: 0, position_seconds: 0, duration_seconds: 0 },
        { onConflict: 'user_id,media_id' },
      );
    await loadHistory();
  };

  const parsePlaylist = async (source: IPTVSource) => {
    if (!user) return;
    setParsingPlaylist(true);
    try {
      const { data, error } = await supabase.functions.invoke('parse-playlist', {
        body: {
          url: source.url,
          type: source.type,
          username: source.username,
          password: source.password,
          sourceId: source.id,
          userId: user.id,
          sourceName: source.name,
        },
      });
      if (error) throw error;
      if (data?.error) throw new Error(data.error);

      if (data?.inserted > 0 || data?.total > 0) {
        const parts = [];
        if (data.channels) parts.push(`${data.channels} channels`);
        if (data.movies) parts.push(`${data.movies} movies`);
        if (data.series) parts.push(`${data.series} series`);
        toast.success(`Parsed ${data.total} items (${parts.join(', ')}) from ${source.name}`);
        await loadParsedMedia();
      } else {
        toast.info('No items found in playlist');
      }
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : 'Unknown error';
      logger.error('AppContext', `Failed to parse playlist: ${message}`);
      toast.error(`Failed to parse: ${message}`);
    }
    setParsingPlaylist(false);
  };

  const loadEpgPrograms = useCallback(async () => {
    if (!user) {
      setEpgPrograms([]);
      return;
    }
    const { data } = await supabase
      .from('epg_programs')
      .select('*')
      .gte('end_time', new Date().toISOString())
      .lte('start_time', new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString())
      .order('start_time', { ascending: true });
    setEpgPrograms(data || []);
  }, [user]);

  useEffect(() => {
    loadEpgPrograms();
  }, [loadEpgPrograms]);

  const parseEpg = async (source: IPTVSource) => {
    if (!user || !source.epg_url) return;
    setParsingEpg(true);
    try {
      const { data, error } = await supabase.functions.invoke('parse-epg', {
        body: { epgUrl: source.epg_url, sourceId: source.id, userId: user.id },
      });
      if (error) throw error;
      if (data?.error) throw new Error(data.error);
      toast.success(`Loaded ${data?.total || 0} programs for ${data?.channels || 0} channels`);
      await loadEpgPrograms();
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : 'Unknown error';
      logger.error('AppContext', `Failed to parse EPG: ${message}`);
      toast.error(`Failed to load EPG: ${message}`);
    }
    setParsingEpg(false);
  };

  return (
    <AppContext.Provider
      value={{
        sources,
        favorites,
        watchHistory,
        addSource,
        updateSource,
        removeSource,
        toggleFavorite,
        isFavorite,
        addToHistory,
        getResume,
        clearResume,
        loadingSources,
        isAppReady,
        parsedMedia,
        parsePlaylist,
        parsingPlaylist,
        epgPrograms,
        parseEpg,
        parsingEpg,
      }}
    >
      {children}
    </AppContext.Provider>
  );
};

// ══════════════════════════════════════════════
// Auto-selecting provider
// ══════════════════════════════════════════════

export const AppProvider = ({ children }: { children: ReactNode }) => {
  if (isNativePlatform()) {
    return <LocalAppProvider>{children}</LocalAppProvider>;
  }
  return <CloudAppProvider>{children}</CloudAppProvider>;
};
