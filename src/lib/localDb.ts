/**
 * Local SQLite-backed data layer for native Capacitor builds.
 * Uses @capacitor-community/sqlite for on-device persistence.
 */

import { CapacitorSQLite, SQLiteConnection, SQLiteDBConnection } from '@capacitor-community/sqlite';
import { startOfHour } from 'date-fns';
import { buildMediaSearch, SEARCH_PAGE_SIZE, type SearchCategory } from './mediaSearch';
import type { MediaRow } from '@/context/AppContext.types';

let sqlite: SQLiteConnection | null = null;
try {
  sqlite = new SQLiteConnection(CapacitorSQLite);
} catch (e) {
  console.error('SQLite plugin not available:', e);
}
let db: SQLiteDBConnection | null = null;

const DB_NAME = 'streaminstuff';

export async function initLocalDb() {
  if (db) return db;
  if (!sqlite) throw new Error('SQLite plugin failed to initialize');

  const ret = await sqlite.checkConnectionsConsistency();
  const isConn = (await sqlite.isConnection(DB_NAME, false)).result;

  if (ret.result && isConn) {
    db = await sqlite.retrieveConnection(DB_NAME, false);
  } else {
    db = await sqlite.createConnection(DB_NAME, false, 'no-encryption', 1, false);
  }

  await db.open();

  // Performance tuning — WAL + larger cache makes startup reads much faster.
  for (const pragma of [
    'PRAGMA journal_mode = WAL',
    'PRAGMA synchronous = NORMAL',
    'PRAGMA cache_size = -16000',
    'PRAGMA temp_store = MEMORY',
  ]) {
    try { await db.query(pragma); } catch { /* unsupported on some platforms */ }
  }

  // Create tables
  await db.execute(`
    CREATE TABLE IF NOT EXISTS iptv_sources (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      type TEXT NOT NULL,
      url TEXT NOT NULL,
      username TEXT,
      password TEXT,
      epg_url TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS parsed_media (
      id TEXT PRIMARY KEY,
      source_id TEXT NOT NULL,
      title TEXT NOT NULL,
      poster TEXT DEFAULT '',
      category TEXT DEFAULT 'channel',
      genre TEXT DEFAULT 'Uncategorized',
      description TEXT DEFAULT '',
      stream_url TEXT DEFAULT '',
      group_name TEXT,
      tvg_id TEXT,
      FOREIGN KEY (source_id) REFERENCES iptv_sources(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS favorites (
      id TEXT PRIMARY KEY,
      media_id TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS watch_history (
      id TEXT PRIMARY KEY,
      media_id TEXT NOT NULL UNIQUE,
      progress REAL DEFAULT 0,
      position_seconds REAL DEFAULT 0,
      duration_seconds REAL DEFAULT 0,
      watched_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS epg_programs (
      id TEXT PRIMARY KEY,
      source_id TEXT NOT NULL,
      channel_id TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT DEFAULT '',
      start_time TEXT NOT NULL,
      end_time TEXT NOT NULL,
      category TEXT DEFAULT '',
      FOREIGN KEY (source_id) REFERENCES iptv_sources(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS downloads (
      media_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      poster TEXT DEFAULT '',
      category TEXT DEFAULT 'movie',
      file_path TEXT NOT NULL,
      file_uri TEXT NOT NULL,
      size INTEGER DEFAULT 0,
      mime TEXT DEFAULT '',
      source_id TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  // Migrations for existing databases
  const columns = await db.query('PRAGMA table_info(parsed_media)');
  const hasTvgId = (columns.values || []).some((column: { name?: string }) => column.name === 'tvg_id');
  if (!hasTvgId) {
    try {
      await db.execute('ALTER TABLE parsed_media ADD COLUMN tvg_id TEXT');
    } catch (error) {
      const message = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
      if (!message.includes('duplicate column')) throw error;
    }
  }

  // Migrate watch_history: add position/duration columns + dedupe + unique index
  const whCols = await db.query('PRAGMA table_info(watch_history)');
  const whColNames = (whCols.values || []).map((c: { name?: string }) => c.name);
  if (!whColNames.includes('position_seconds')) {
    try {
      await db.execute('ALTER TABLE watch_history ADD COLUMN position_seconds REAL DEFAULT 0');
    } catch (e) {
      const m = e instanceof Error ? e.message.toLowerCase() : String(e).toLowerCase();
      if (!m.includes('duplicate column')) throw e;
    }
  }
  if (!whColNames.includes('duration_seconds')) {
    try {
      await db.execute('ALTER TABLE watch_history ADD COLUMN duration_seconds REAL DEFAULT 0');
    } catch (e) {
      const m = e instanceof Error ? e.message.toLowerCase() : String(e).toLowerCase();
      if (!m.includes('duplicate column')) throw e;
    }
  }
  // Dedupe pre-existing rows then enforce uniqueness on media_id
  try {
    await db.execute(
      `DELETE FROM watch_history
       WHERE rowid NOT IN (
         SELECT MAX(rowid) FROM watch_history GROUP BY media_id
       )`,
    );
    await db.execute('CREATE UNIQUE INDEX IF NOT EXISTS watch_history_media_unique ON watch_history(media_id)');
  } catch (e) {
    // Index creation can fail if duplicates remain; ignore.
  }

  try {
    await db.execute(`
      CREATE INDEX IF NOT EXISTS idx_media_title ON parsed_media(title);
      CREATE INDEX IF NOT EXISTS idx_media_cat ON parsed_media(category);
      CREATE INDEX IF NOT EXISTS idx_media_cat_group ON parsed_media(category, group_name);
      CREATE INDEX IF NOT EXISTS idx_media_source ON parsed_media(source_id);
      CREATE INDEX IF NOT EXISTS idx_epg_window ON epg_programs(end_time, start_time);
      CREATE INDEX IF NOT EXISTS idx_epg_channel ON epg_programs(channel_id);
    `);
  } catch {
    // ignore index errors
  }

  return db;
}

function uuid() {
  return crypto.randomUUID();
}

// ── Sources ─────────────────────────────────────────────────

export async function getSources() {
  const d = await initLocalDb();
  const res = await d.query('SELECT * FROM iptv_sources ORDER BY created_at DESC');
  return res.values || [];
}

export async function addSourceLocal(source: {
  name: string;
  type: string;
  url: string;
  username?: string;
  password?: string;
  epg_url?: string;
}) {
  const d = await initLocalDb();
  const id = uuid();
  await d.run(
    'INSERT INTO iptv_sources (id, name, type, url, username, password, epg_url) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [
      id,
      source.name,
      source.type,
      source.url,
      source.username || null,
      source.password || null,
      source.epg_url || null,
    ],
  );
  return id;
}

export async function updateSourceLocal(
  id: string,
  fields: { name?: string; url?: string; username?: string; password?: string; epg_url?: string },
) {
  const d = await initLocalDb();
  const sets: string[] = [];
  const vals: unknown[] = [];
  if (fields.name !== undefined) {
    sets.push('name = ?');
    vals.push(fields.name);
  }
  if (fields.url !== undefined) {
    sets.push('url = ?');
    vals.push(fields.url);
  }
  if (fields.username !== undefined) {
    sets.push('username = ?');
    vals.push(fields.username || null);
  }
  if (fields.password !== undefined) {
    sets.push('password = ?');
    vals.push(fields.password || null);
  }
  if (fields.epg_url !== undefined) {
    sets.push('epg_url = ?');
    vals.push(fields.epg_url || null);
  }
  if (sets.length === 0) return;
  vals.push(id);
  await d.run(`UPDATE iptv_sources SET ${sets.join(', ')} WHERE id = ?`, vals);
}

export async function removeSourceLocal(id: string) {
  const d = await initLocalDb();
  await d.run('DELETE FROM parsed_media WHERE source_id = ?', [id]);
  await d.run('DELETE FROM iptv_sources WHERE id = ?', [id]);
}

// ── Parsed Media ────────────────────────────────────────────

/** Lower-cased EPG ids of all live channels, used to trim oversized guides. */
export async function getChannelTvgIds(): Promise<Set<string>> {
  const d = await initLocalDb();
  const res = await d.query(
    "SELECT DISTINCT tvg_id FROM parsed_media WHERE category = 'channel' AND tvg_id IS NOT NULL AND tvg_id != ''",
  );
  return new Set((res.values || []).map((r: { tvg_id: string }) => r.tvg_id.trim().toLowerCase()));
}

export async function getParsedMedia() {
  const d = await initLocalDb();
  const res = await d.query(
    "SELECT id, title, poster, category, genre, source_id, stream_url, group_name, tvg_id, '' AS description FROM parsed_media ORDER BY title ASC",
  );
  return res.values || [];
}

/** EPG loading needs only this source's channels, not the entire catalog. */
export async function getSourceChannels(sourceId: string): Promise<MediaRow[]> {
  const d = await initLocalDb();
  const res = await d.query(
    "SELECT id, title, source_id, category, stream_url, tvg_id FROM parsed_media WHERE source_id = ? AND category = 'channel' ORDER BY title ASC",
    [sourceId],
  );
  return (res.values || []) as MediaRow[];
}

/** Query the full on-device catalog, returning only one page and a lookahead row. */
export async function searchMediaLocal(query: string, category: SearchCategory, offset = 0) {
  const d = await initLocalDb();
  const search = buildMediaSearch(query, category, offset);
  const res = await d.query(search.statement, search.values);
  const rows = (res.values || []) as MediaRow[];
  return { rows: rows.slice(0, SEARCH_PAGE_SIZE), hasMore: rows.length > SEARCH_PAGE_SIZE };
}

export async function getMediaLocal(id: string): Promise<MediaRow | null> {
  const d = await initLocalDb();
  const res = await d.query('SELECT * FROM parsed_media WHERE id = ? LIMIT 1', [id]);
  return (res.values?.[0] as MediaRow | undefined) || null;
}

export async function insertParsedMedia(
  sourceId: string,
  items: Array<{
    title: string;
    logo: string;
    category: string;
    group: string;
    url: string;
    sourceName?: string;
    tvgId?: string;
  }>,
) {
  const d = await initLocalDb();
  // Delete old records for this source
  await d.run('DELETE FROM parsed_media WHERE source_id = ?', [sourceId]);

  // Batch insert inside a single transaction for massive speedup
  const BATCH_SIZE = 500;
  for (let i = 0; i < items.length; i += BATCH_SIZE) {
    const batch = items.slice(i, i + BATCH_SIZE);
    const statements = batch.map((item) => ({
      statement:
        'INSERT INTO parsed_media (id, source_id, title, poster, category, genre, description, stream_url, group_name, tvg_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      values: [
        uuid(),
        sourceId,
        item.title,
        item.logo || '',
        item.category,
        item.group || 'Uncategorized',
        `From ${item.sourceName || 'source'}`,
        item.url,
        item.group || null,
        item.tvgId || null,
      ],
    }));
    await d.executeSet(statements);
    // Yield so the UI stays responsive during 40k+ row inserts
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

// ── Favorites ───────────────────────────────────────────────

export async function getFavorites() {
  const d = await initLocalDb();
  const res = await d.query('SELECT media_id FROM favorites');
  return (res.values || []).map((r: { media_id: string }) => r.media_id);
}

export async function toggleFavoriteLocal(mediaId: string) {
  const d = await initLocalDb();
  const existing = await d.query('SELECT id FROM favorites WHERE media_id = ?', [mediaId]);
  if (existing.values && existing.values.length > 0) {
    await d.run('DELETE FROM favorites WHERE media_id = ?', [mediaId]);
  } else {
    await d.run('INSERT INTO favorites (id, media_id) VALUES (?, ?)', [uuid(), mediaId]);
  }
}

// ── Watch History ───────────────────────────────────────────

export async function getWatchHistory() {
  const d = await initLocalDb();
  const res = await d.query(
    'SELECT media_id, progress, position_seconds, duration_seconds, watched_at FROM watch_history ORDER BY watched_at DESC LIMIT 100',
  );
  return (res.values || []).map(
    (r: {
      media_id: string;
      progress: number;
      position_seconds?: number;
      duration_seconds?: number;
      watched_at: string;
    }) => ({
      id: r.media_id,
      progress: r.progress || 0,
      position: r.position_seconds || 0,
      duration: r.duration_seconds || 0,
      finished: (r.progress || 0) >= 0.95,
      timestamp: r.watched_at,
    }),
  );
}

export async function addToHistoryLocal(
  mediaId: string,
  progress: number,
  positionSeconds = 0,
  durationSeconds = 0,
) {
  const d = await initLocalDb();
  // UPSERT keyed on media_id (unique index above)
  await d.run(
    `INSERT INTO watch_history (id, media_id, progress, position_seconds, duration_seconds, watched_at)
     VALUES (?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(media_id) DO UPDATE SET
       progress = excluded.progress,
       position_seconds = excluded.position_seconds,
       duration_seconds = CASE WHEN excluded.duration_seconds > 0 THEN excluded.duration_seconds ELSE watch_history.duration_seconds END,
       watched_at = datetime('now')`,
    [uuid(), mediaId, progress, positionSeconds, durationSeconds],
  );
}

// ── EPG Programs ───────────────────────────────────────────

export async function getEpgPrograms() {
  const d = await initLocalDb();
  const windowStart = startOfHour(new Date()).toISOString();
  const cutoff = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  const res = await d.query(
    'SELECT * FROM epg_programs WHERE end_time > ? AND start_time < ? ORDER BY start_time ASC',
    [windowStart, cutoff],
  );
  return res.values || [];
}

export async function insertEpgPrograms(
  sourceId: string,
  programs: Array<{
    channel_id: string;
    title: string;
    description: string;
    start_time: string;
    end_time: string;
    category: string;
  }>,
) {
  const d = await initLocalDb();

  // Reduced batch size to minimize memory pressure
  const BATCH_SIZE = 200;
  for (let i = 0; i < programs.length; i += BATCH_SIZE) {
    const batch = programs.slice(i, i + BATCH_SIZE);
    const statements = batch.map((p) => ({
      statement:
        'INSERT INTO epg_programs (id, source_id, channel_id, title, description, start_time, end_time, category) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      values: [uuid(), sourceId, p.channel_id, p.title, p.description, p.start_time, p.end_time, p.category],
    }));
    await d.executeSet(statements);
    
    // Yield to UI thread every 5 batches to prevent freezing
    if (i % (BATCH_SIZE * 5) === 0 && i > 0) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
}

export async function replaceEpgPrograms(
  sourceId: string,
  programs: Array<{
    channel_id: string;
    title: string;
    description: string;
    start_time: string;
    end_time: string;
    category: string;
  }>,
) {
  const d = await initLocalDb();
  await d.run('DELETE FROM epg_programs WHERE source_id = ?', [sourceId]);
  await insertEpgPrograms(sourceId, programs);
}

// ── Downloads ───────────────────────────────────────────────

export interface DownloadRow {
  media_id: string;
  title: string;
  poster: string;
  category: string;
  file_path: string;
  file_uri: string;
  size: number;
  mime: string;
  source_id: string | null;
  created_at: string;
}

export async function getDownloads(): Promise<DownloadRow[]> {
  const d = await initLocalDb();
  const res = await d.query('SELECT * FROM downloads ORDER BY created_at DESC');
  return (res.values || []) as DownloadRow[];
}

export async function getDownload(mediaId: string): Promise<DownloadRow | null> {
  const d = await initLocalDb();
  const res = await d.query('SELECT * FROM downloads WHERE media_id = ?', [mediaId]);
  const rows = (res.values || []) as DownloadRow[];
  return rows[0] || null;
}

export async function saveDownload(row: Omit<DownloadRow, 'created_at'>) {
  const d = await initLocalDb();
  await d.run(
    `INSERT OR REPLACE INTO downloads
     (media_id, title, poster, category, file_path, file_uri, size, mime, source_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [row.media_id, row.title, row.poster, row.category, row.file_path, row.file_uri, row.size, row.mime, row.source_id],
  );
}

export async function removeDownload(mediaId: string) {
  const d = await initLocalDb();
  await d.run('DELETE FROM downloads WHERE media_id = ?', [mediaId]);
}
