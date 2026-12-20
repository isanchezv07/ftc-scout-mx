export type FtcEvent = {
  code: string;
  name: string;
  typeName?: string;
  dateStart?: string;
  dateEnd?: string;
  venue?: string;
  city?: string;
  stateprov?: string;
  country?: string;
  website?: string;
  liveStreamUrl?: string;
  timezone?: string;
};

export type FtcTeam = {
  teamNumber: number;
  nameShort?: string;
  nameFull?: string;
  schoolName?: string;
  city?: string;
  stateProv?: string;
  country?: string;
  rookieYear?: number;
  website?: string;
};

export type FtcMatchTeam = {
  teamNumber: number;
  station: string;
  dq?: boolean;
  onField?: boolean;
};

export type FtcMatch = {
  matchNumber: number;
  tournamentLevel: string;
  series?: number;
  description?: string;
  startTime?: string;
  scoreRedFinal?: number | null;
  scoreBlueFinal?: number | null;
  scoreRedAuto?: number | null;
  scoreBlueAuto?: number | null;
  scoreRedFoul?: number | null;
  scoreBlueFoul?: number | null;
  teams?: FtcMatchTeam[];
};

export type FtcRanking = {
  rank: number;
  teamNumber: number;
  teamName?: string;
  sortOrder1: number;
  sortOrder2: number;
  sortOrder3: number;
  sortOrder4: number;
  sortOrder5: number;
  sortOrder6: number;
  wins: number;
  losses: number;
  ties: number;
  qualAverage: number;
  dq: number;
  matchesPlayed: number;
};

export type FtcAward = {
  awardId?: number;
  eventCode?: string;
  name: string;
  series?: number;
  teamNumber?: number | null;
  person?: string | null;
  fullTeamName?: string | null;
};

export type FtcAlliance = {
  number: number;
  captain?: { teamNumber: number; displayTeamNumber?: string; teamName?: string } | null;
  round1?: { teamNumber: number; displayTeamNumber?: string; teamName?: string } | null;
  round2?: { teamNumber: number; displayTeamNumber?: string; teamName?: string } | null;
  round3?: { teamNumber: number; displayTeamNumber?: string; teamName?: string } | null;
  backup?: { teamNumber: number; displayTeamNumber?: string; teamName?: string } | null;
  backupReplaced?: { teamNumber: number; displayTeamNumber?: string; teamName?: string } | null;
  name?: string;
};

export type FtcAdvancement = {
  team: number;
  displayTeam?: string;
  slot?: number;
  criteria?: string;
  declined?: boolean;
  status?: string;
};

type CacheEntry<T> = { expires: number; value: T };

const API_BASE = "https://ftc-api.firstinspires.org/v2.0";
const DEFAULT_SEASON = "2026";
const CACHE_TTL_MS = 1000 * 60 * 5; // 5 min
const cache = new Map<string, CacheEntry<unknown>>();
const inflight = new Map<string, Promise<unknown>>();

function getAuthHeader(): string | null {
  const username = import.meta.env.FIRST_USERNAME || "";
  const token = import.meta.env.FIRST_AUTH_TOKEN || "";

  if (!username || !token) return null;

  const raw = `${username}:${token}`;
  const encoded =
    typeof btoa === "function"
      ? btoa(raw)
      : Buffer.from(raw).toString("base64");
  return `Basic ${encoded}`;
}

export function hasFtcCredentials(): boolean {
  return getAuthHeader() !== null;
}

export class FtcApiError extends Error {
  status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "FtcApiError";
    this.status = status;
  }
}

async function fetchJson<T>(
  path: string,
  timeoutMs = 9000,
  opts: { allow404?: boolean } = {},
): Promise<T | null> {
  const key = path;
  const now = Date.now();
  const cached = cache.get(key) as CacheEntry<T> | undefined;
  if (cached && cached.expires > now) return cached.value;

  const pending = inflight.get(key) as Promise<T | null> | undefined;
  if (pending) return pending;

  const auth = getAuthHeader();
  if (!auth) {
    throw new FtcApiError(
      "Missing FTC API credentials. Set FTC_USERNAME and FTC_TOKEN (or FIRST_USERNAME/FIRST_AUTH_TOKEN).",
    );
  }

  const promise = (async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`${API_BASE}${path}`, {
        headers: {
          Authorization: auth,
          Accept: "application/json",
        },
        signal: controller.signal,
      });
      if (!res.ok) {
        if (opts.allow404 && (res.status === 404 || res.status === 400)) {
          return null;
        }
        const msg = `[ftc] ${res.status} ${res.statusText} for ${path}`;
        console.error(msg);
        throw new FtcApiError(msg, res.status);
      }
      const data = (await res.json()) as T;
      cache.set(key, { expires: Date.now() + CACHE_TTL_MS, value: data });
      return data;
    } catch (err) {
      if (err instanceof FtcApiError) throw err;
      console.error(`[ftc] fetch failed for ${path}:`, err);
      // For optional endpoints, fail soft; for core endpoints callers can handle null
      if (opts.allow404) return null;
      throw new FtcApiError(`[ftc] fetch failed for ${path}: ${String(err)}`);
    } finally {
      clearTimeout(timer);
      inflight.delete(key);
    }
  })();

  inflight.set(key, promise as Promise<unknown>);
  return promise;
}

export function getSeason(): string {
  return import.meta.env.FTC_SEASON || DEFAULT_SEASON;
}

const MX_QUALIFIER_TYPES = new Set(["Qualifier", "LeagueTournament", "LeagueMeet"]);
const MX_ALLOWED_TYPES = new Set(["Qualifier"]); // "solo regionales" por ahora

export function isMexicoRegional(event: FtcEvent): boolean {
  const country = (event.country || "").toLowerCase();
  const inMexico = country.includes("mex") || country.includes("méx");
  const type = event.typeName || "";
  // "Solo regionales": Qualifier events in Mexico (torneos regionales)
  return inMexico && MX_ALLOWED_TYPES.has(type);
}

export async function getMexicoRegionalEvents(
  season = getSeason(),
): Promise<FtcEvent[]> {
  const data = await fetchJson<{ events?: FtcEvent[] }>(`/${season}/events`);
  const events = data?.events ?? [];
  return events
    .filter(isMexicoRegional)
    .sort((a, b) => {
      const da = a.dateStart ? Date.parse(a.dateStart) : 0;
      const db = b.dateStart ? Date.parse(b.dateStart) : 0;
      return da - db;
    });
}

export async function getEventDetails(
  season: string,
  code: string,
): Promise<{
  event: FtcEvent | null;
  teams: FtcTeam[];
  matches: FtcMatch[];
  rankings: FtcRanking[];
  awards: FtcAward[];
  alliances: FtcAlliance[];
  advancement: FtcAdvancement[];
  advancementTo: string | null;
}> {
  const safeCode = encodeURIComponent(code);
  const [
    eventRes,
    teamsRes,
    matchesRes,
    rankingsRes,
    awardsRes,
    alliancesRes,
    advancementRes,
  ] = await Promise.all([
    fetchJson<{ events?: FtcEvent[] }>(`/${season}/events?eventCode=${safeCode}`),
    fetchJson<{ teams?: FtcTeam[] }>(`/${season}/teams?eventCode=${safeCode}`),
    // Single request returns practice + qual + playoff (faster and avoids level-filter quirks).
    fetchJson<{ matches?: FtcMatch[]; Matches?: FtcMatch[] }>(`/${season}/matches/${safeCode}`),
    fetchJson<{ Rankings?: FtcRanking[]; rankings?: FtcRanking[] }>(`/${season}/rankings/${safeCode}`, 9000, { allow404: true }),
    fetchJson<{ awards?: FtcAward[]; Awards?: FtcAward[] }>(`/${season}/awards/${safeCode}`, 9000, { allow404: true }),
    fetchJson<{ alliances?: FtcAlliance[]; Alliances?: FtcAlliance[] }>(
      `/${season}/alliances/${safeCode}`,
      9000,
      { allow404: true },
    ),
    fetchJson<{ advancement?: FtcAdvancement[]; Advancement?: FtcAdvancement[]; advancesTo?: string }>(
      `/${season}/advancement/${safeCode}`,
      9000,
      { allow404: true },
    ),
  ]);

  const event = eventRes?.events?.[0] ?? null;
  const teams = (teamsRes?.teams ?? []).slice().sort((a, b) => a.teamNumber - b.teamNumber);

  // Dedupe by level+series+matchNumber (defensive)
  const seen = new Set<string>();
  const merged: FtcMatch[] = [];
  for (const m of ((matchesRes as any)?.matches ?? (matchesRes as any)?.Matches ?? []) as FtcMatch[]) {
    const k = `${m.tournamentLevel}|${m.series ?? 0}|${m.matchNumber}`;
    if (seen.has(k)) continue;
    seen.add(k);
    merged.push(m);
  }
  const matches = merged.sort(compareMatches);

  const rankings = (((rankingsRes as any)?.Rankings ?? (rankingsRes as any)?.rankings ?? []) as FtcRanking[])
    .slice()
    .sort((a, b) => (a.rank ?? 999) - (b.rank ?? 999));

  const awards = (((awardsRes as any)?.awards ?? (awardsRes as any)?.Awards ?? []) as FtcAward[])
    .slice()
    .sort((a, b) => {
      const nameCmp = (a.name || "").localeCompare(b.name || "");
      if (nameCmp !== 0) return nameCmp;
      return (a.series ?? 0) - (b.series ?? 0);
    });

  const alliances = (((alliancesRes as any)?.alliances ?? (alliancesRes as any)?.Alliances ?? []) as FtcAlliance[])
    .slice()
    .sort((a: FtcAlliance, b: FtcAlliance) => (a.number ?? 0) - (b.number ?? 0));

  const advancement = (((advancementRes as any)?.advancement ?? (advancementRes as any)?.Advancement ?? []) as FtcAdvancement[])
    .slice()
    .sort((a: FtcAdvancement, b: FtcAdvancement) => (a.slot ?? 999) - (b.slot ?? 999));
  const advancementTo = (advancementRes as any)?.advancesTo ?? null;

  return { event, teams, matches, rankings, awards, alliances, advancement, advancementTo };
}

function levelOrder(level: string | undefined): number {
  const l = (level || "").toLowerCase();
  if (l.includes("practice")) return 1;
  if (l.includes("qual")) return 2;
  if (l.includes("playoff")) return 3;
  return 4;
}

export function compareMatches(a: FtcMatch, b: FtcMatch): number {
  const la = levelOrder(a.tournamentLevel);
  const lb = levelOrder(b.tournamentLevel);
  if (la !== lb) return la - lb;
  const sa = a.series ?? 0;
  const sb = b.series ?? 0;
  if (sa !== sb) return sa - sb;
  return (a.matchNumber ?? 0) - (b.matchNumber ?? 0);
}

export function matchLabel(m: FtcMatch): string {
  const level = (m.tournamentLevel || "").toLowerCase();
  if (level.includes("qual")) return `Q-${m.matchNumber}`;
  if (level.includes("playoff")) {
    const series = m.series ? `S${m.series}-` : "";
    return `P-${series}${m.matchNumber}`;
  }
  if (level.includes("practice")) return `PR-${m.matchNumber}`;
  return `M-${m.matchNumber}`;
}

export function formatDateRange(start?: string, end?: string): string {
  if (!start) return "Fecha por confirmar";
  const s = new Date(start);
  const e = end ? new Date(end) : null;
  const opts: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", year: "numeric" };
  const locale = "es-MX";
  if (!e || s.toDateString() === e.toDateString()) {
    return s.toLocaleDateString(locale, opts);
  }
  const sameMonth = s.getMonth() === e.getMonth() && s.getFullYear() === e.getFullYear();
  if (sameMonth) {
    return `${s.getDate()}–${e.getDate()} ${s.toLocaleDateString(locale, { month: "short", year: "numeric" })}`;
  }
  return `${s.toLocaleDateString(locale, { day: "numeric", month: "short" })} – ${e.toLocaleDateString(locale, opts)}`;
}

export function eventStatus(start?: string, end?: string): "upcoming" | "live" | "done" {
  if (!start) return "upcoming";
  const now = Date.now();
  const s = new Date(start).getTime();
  const e = end ? new Date(end).getTime() + 24 * 60 * 60 * 1000 : s + 24 * 60 * 60 * 1000;
  if (now < s) return "upcoming";
  if (now > e) return "done";
  return "live";
}
