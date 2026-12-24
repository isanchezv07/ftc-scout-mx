import { SEED_EVENT_PLAYLISTS } from "./youtube-videos";
import type { FtcMatch } from "./ftc";

export const CLIPPERONI_CHANNEL_HANDLE = "@Clipperoni95";
export const CLIPPERONI_CHANNEL_URL = "https://www.youtube.com/@Clipperoni95";
const CHANNEL_PLAYLISTS_URL = `${CLIPPERONI_CHANNEL_URL}/playlists`;
const CACHE_TTL_MS = 1000 * 60 * 30; // 30 min
const FETCH_TIMEOUT_MS = 6500;

export type MatchVideoHint = { season: string; code: string; name?: string };

type IndexedEvent = {
  season: string;
  eventCode: string;
  playlistId: string;
  videos: Record<string, string>;
};

let indexCache: { expires: number; events: IndexedEvent[] } | null = null;
let indexInflight: Promise<IndexedEvent[]> | null = null;

function normalize(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** Normalized FTC match description (strips "Tiebreaker" suffixes and collapses whitespace). */
function normalizeDescription(description?: string): string {
  return normalize((description || "").replace(/\s+tiebreaker\b.*$/i, ""));
}

/** Stable key shared by FTC matches and Clipperoni video titles. */
export function matchVideoKey(match: Pick<FtcMatch, "tournamentLevel" | "matchNumber" | "series" | "description">): string | null {
  const level = (match.tournamentLevel || "").toLowerCase();
  if (level.includes("qual")) return `q${match.matchNumber}`;
  if (level.includes("playoff")) {
    const desc = normalizeDescription(match.description);
    if (desc && /match\s+\d+/.test(desc)) return `p:${desc}`;
    return `p:s${match.series ?? 0}m${match.matchNumber}`;
  }
  if (level.includes("practice")) return `pr${match.matchNumber}`;
  return null;
}

/** Parse the leading match label from a Clipperoni video title (event name follows it). */
function videoTitleKey(title: string): string | null {
  const qual = /^\s*Qualification\s+(\d+)\b/i.exec(title);
  if (qual) return `q${qual[1]}`;
  const playoff = /^\s*((?:Upper|Lower|Final)\s+Bracket\s+Round\s+\d+\s+Match\s+\d+)\b/i.exec(title);
  if (playoff) return `p:${normalize(playoff[1])}`;
  return null;
}

function videoTitleYear(title: string): string | null {
  const year = /\b(20\d{2})\b/.exec(title);
  return year ? year[1] : null;
}

const GENERIC_WORDS = new Set([
  "torneo", "regional", "ftc", "biobuzz", "decode", "de", "del", "la", "el", "los", "las", "y",
  "mexico", "first", "tech", "challenge", "clipperoni",
]);

function eventTokens(value: string): Set<string> {
  const tokens = normalize(value)
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w && !GENERIC_WORDS.has(w) && !/^20\d{2}$/.test(w));
  const set = new Set(tokens);
  // "CHMD" is the acronym used in YouTube playlist titles for Colegio Hebreo Maguen David.
  if (set.has("chmd")) for (const a of ["colegio", "hebreo", "maguen", "david"]) set.add(a);
  return set;
}

function tokenOverlap(a: Set<string>, b: Set<string>): number {
  let common = 0;
  for (const w of a) if (b.has(w)) common++;
  return common / Math.max(1, Math.min(a.size, b.size));
}

function collectLockups(node: unknown, out: Record<string, any>[] = []): Record<string, any>[] {
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const item of node) collectLockups(item, out);
    return out;
  }
  const obj = node as Record<string, any>;
  if (obj.lockupViewModel) out.push(obj.lockupViewModel);
  if (obj.playlistVideoRenderer) out.push(obj.playlistVideoRenderer);
  for (const value of Object.values(obj)) collectLockups(value, out);
  return out;
}

function extractInitialData(html: string): Record<string, any> | null {
  const match = /var ytInitialData = (\{[\s\S]*?\});<\/script>/.exec(html);
  if (!match) return null;
  try {
    return JSON.parse(match[1]);
  } catch {
    return null;
  }
}

async function fetchHtml(url: string): Promise<string | null> {
  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; FtcScoutMX/1.0)",
        "Accept-Language": "es-419,es;q=0.9,en;q=0.8",
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  }
}

function lockupTitle(lockup: Record<string, any>): string {
  return (
    lockup.metadata?.lockupMetadataViewModel?.title?.content ||
    lockup.title?.runs?.map((r: any) => r.text).join("") ||
    lockup.title?.simpleText ||
    ""
  );
}

type ChannelPlaylist = { playlistId: string; title: string };

function parseChannelPlaylists(data: Record<string, any>): ChannelPlaylist[] {
  const out: ChannelPlaylist[] = [];
  const seen = new Set<string>();
  for (const lockup of collectLockups(data)) {
    const cmd = lockup.rendererContext?.commandContext?.onTap?.innertubeCommand;
    const url = cmd?.commandMetadata?.webCommandMetadata?.url || "";
    const playlistId = cmd?.watchEndpoint?.playlistId || /\blist=([^&]+)/.exec(url)?.[1];
    const title = lockupTitle(lockup);
    if (!playlistId || !title || seen.has(playlistId)) continue;
    seen.add(playlistId);
    out.push({ playlistId, title });
  }
  return out;
}

type PlaylistVideo = { key: string; videoId: string };

function parsePlaylistVideos(data: Record<string, any>): { videos: PlaylistVideo[]; season: string | null } {
  const videos: PlaylistVideo[] = [];
  const seen = new Set<string>();
  let season: string | null = null;

  for (const lockup of collectLockups(data)) {
    const title = lockupTitle(lockup);
    const key = title ? videoTitleKey(title) : null;
    const videoId = lockup.contentId || lockup.videoId;
    if (!key || !videoId || seen.has(key)) continue;
    seen.add(key);
    videos.push({ key, videoId });
    const year = videoTitleYear(title);
    if (year) season = year;
  }
  return { videos, season };
}

async function loadLiveIndex(hints: MatchVideoHint[]): Promise<IndexedEvent[]> {
  const html = await fetchHtml(CHANNEL_PLAYLISTS_URL);
  const data = html ? extractInitialData(html) : null;
  if (!data) return [];

  const playlists = parseChannelPlaylists(data);
  if (playlists.length === 0) return [];

  // Map known playlist IDs to their FTC events first; infer remaining ones by name similarity.
  const byPlaylistId = new Map<string, MatchVideoHint>();
  const usedEvents = new Set<string>();
  for (const seed of SEED_EVENT_PLAYLISTS) {
    const hint = hints.find((h) => h.code === seed.eventCode && h.season === seed.season)
      || { season: seed.season, code: seed.eventCode };
    byPlaylistId.set(seed.playlistId, hint);
    usedEvents.add(`${hint.season}|${hint.code}`);
  }

  const details = await Promise.all(
    playlists.map(async (pl) => {
      const page = await fetchHtml(`https://www.youtube.com/playlist?list=${encodeURIComponent(pl.playlistId)}`);
      const parsed = page ? extractInitialData(page) : null;
      return { pl, parsed: parsed ? parsePlaylistVideos(parsed) : null };
    }),
  );

  const events: IndexedEvent[] = [];
  for (const { pl, parsed } of details) {
    if (!parsed || parsed.videos.length === 0) continue;
    let hint = byPlaylistId.get(pl.playlistId);
    const season = parsed.season;

    if (!hint) {
      const candidates = hints.filter((h) => (!season || h.season === season) && !usedEvents.has(`${h.season}|${h.code}`));
      const pool = candidates.length ? candidates : hints.filter((h) => !season || h.season === season);
      const plTokens = eventTokens(pl.title);
      let best: MatchVideoHint | null = null;
      let bestScore = 0;
      for (const candidate of pool) {
        const score = tokenOverlap(plTokens, eventTokens(candidate.name || ""));
        if (score > bestScore) {
          bestScore = score;
          best = candidate;
        }
      }
      if (best && bestScore >= 0.5) hint = best;
    }
    if (!hint) continue;
    usedEvents.add(`${hint.season}|${hint.code}`);

    const videos: Record<string, string> = {};
    for (const v of parsed.videos) videos[v.key] = v.videoId;
    events.push({ season: hint.season, eventCode: hint.code, playlistId: pl.playlistId, videos });
  }
  return events;
}

function seedIndex(hints: MatchVideoHint[]): IndexedEvent[] {
  return SEED_EVENT_PLAYLISTS
    .filter((seed) => !hints.length || hints.some((h) => h.code === seed.eventCode && h.season === seed.season))
    .map((seed) => ({
      season: seed.season,
      eventCode: seed.eventCode,
      playlistId: seed.playlistId,
      videos: seed.videos,
    }));
}

function mergeEvents(seed: IndexedEvent[], live: IndexedEvent[]): IndexedEvent[] {
  const map = new Map<string, IndexedEvent>();
  for (const ev of [...seed, ...live]) {
    const k = `${ev.season}|${ev.eventCode}`;
    const prev = map.get(k);
    if (prev) {
      map.set(k, {
        ...prev,
        playlistId: ev.playlistId || prev.playlistId,
        videos: { ...prev.videos, ...ev.videos },
      });
    } else {
      map.set(k, ev);
    }
  }
  return [...map.values()];
}

/**
 * Builds the match -> Clipperoni YouTube video index.
 * Always seeded with the known playlists (works offline), then merged with a cached
 * live refresh of https://www.youtube.com/@Clipperoni95/playlists when reachable.
 */
export async function getMatchVideoIndex(hints: MatchVideoHint[] = []): Promise<MatchVideoIndex> {
  const now = Date.now();
  if (!indexCache || indexCache.expires <= now) {
    if (!indexInflight) {
      indexInflight = loadLiveIndex(hints)
        .then((live) => {
          indexCache = { expires: Date.now() + CACHE_TTL_MS, events: mergeEvents(seedIndex([]), live) };
          return indexCache.events;
        })
        .catch(() => {
          indexCache = { expires: Date.now() + CACHE_TTL_MS, events: seedIndex([]) };
          return indexCache.events;
        })
        .finally(() => {
          indexInflight = null;
        });
    }
    await indexInflight;
  }
  return new MatchVideoIndex(indexCache?.events ?? seedIndex([]));
}

export class MatchVideoIndex {
  private byEvent = new Map<string, IndexedEvent>();

  constructor(events: IndexedEvent[]) {
    for (const ev of events) this.byEvent.set(`${ev.season}|${ev.eventCode}`, ev);
  }

  findMatchVideo(season: string, eventCode: string, match: Pick<FtcMatch, "tournamentLevel" | "matchNumber" | "series" | "description">): string | null {
    const key = matchVideoKey(match);
    if (!key) return null;
    const videoId = this.byEvent.get(`${season}|${eventCode}`)?.videos[key];
    return videoId ? `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}` : null;
  }

  getEventPlaylistUrl(season: string, eventCode: string): string | null {
    const playlistId = this.byEvent.get(`${season}|${eventCode}`)?.playlistId;
    return playlistId ? `https://www.youtube.com/playlist?list=${encodeURIComponent(playlistId)}` : null;
  }

  getChannelUrl(): string {
    return CLIPPERONI_CHANNEL_URL;
  }
}
