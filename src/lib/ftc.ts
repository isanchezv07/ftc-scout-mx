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


export type TeamEventSummary = {
  season: string;
  event: FtcEvent;
  rank?: FtcRanking | null;
  awards: FtcAward[];
  matches: FtcMatch[];
  alliance: FtcAlliance | null;
};

export type TeamProfile = {
  team: FtcTeam | null;
  seasons: string[];
  events: TeamEventSummary[];
  totals: {
    eventsPlayed: number;
    wins: number;
    losses: number;
    ties: number;
    matchesPlayed: number;
    qualWins: number;
    qualLosses: number;
    qualTies: number;
    playoffWins: number;
    playoffLosses: number;
    playoffTies: number;
    avgAllianceScore: number | null;
    bestAllianceScore: number | null;
    avgMargin: number | null;
    awardsCount: number;
    topAward: string | null;
  };
};

function normalizeText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

export function teamDisplayName(team: Pick<FtcTeam, "nameShort" | "nameFull" | "teamNumber">): string {
  return team.nameShort || team.nameFull || `Equipo ${team.teamNumber}`;
}

export function awardPriority(name: string): number {
  const n = (name || "").toLowerCase();
  if (n.includes("inspire")) return 100;
  if (n.includes("winning alliance") || (n.includes("winner") && n.includes("alliance"))) return 90;
  if (n.includes("finalist alliance") || n.includes("finalist")) return 80;
  if (n.includes("think")) return 70;
  if (n.includes("connect")) return 60;
  if (n.includes("sustain")) return 50;
  if (n.includes("innovate")) return 40;
  if (n.includes("control")) return 30;
  if (n.includes("motivate")) return 25;
  if (n.includes("reach")) return 20;
  if (n.includes("design")) return 10;
  if (n.includes("judges")) return 5;
  return 0;
}

export function compareAwards(a: FtcAward, b: FtcAward): number {
  const pa = awardPriority(a.name || "");
  const pb = awardPriority(b.name || "");
  if (pa !== pb) return pb - pa;
  const nameCmp = (a.name || "").localeCompare(b.name || "", "es");
  if (nameCmp !== 0) return nameCmp;
  return (a.series ?? 999) - (b.series ?? 999);
}

export type LeaderboardRow = {
  teamNumber: number;
  name: string;
  eventsPlayed: number;
  matchesPlayed: number;
  wins: number;
  losses: number;
  ties: number;
  winRate: number | null;
  avgAllianceScore: number | null;
  bestAllianceScore: number | null;
  avgMargin: number | null;
  awards: number;
  top5Finishes: number;
  bestRank: number | null;
  avgRank: number | null;
};

export async function getMexicoLeaderboard(season = getSeason()): Promise<{
  season: string;
  eventsCount: number;
  rows: LeaderboardRow[];
}> {
  const events = await getMexicoRegionalEvents(season);
  const details = await Promise.all(
    events.map((e) => getEventDetails(season, e.code).catch(() => null)),
  );

  type Agg = {
    teamNumber: number;
    name: string;
    eventsPlayed: number;
    matchesPlayed: number;
    wins: number;
    losses: number;
    ties: number;
    scoreSum: number;
    scoreCount: number;
    bestAllianceScore: number | null;
    marginSum: number;
    marginCount: number;
    awards: number;
    top5Finishes: number;
    rankSum: number;
    rankCount: number;
    bestRank: number | null;
  };

  const map = new Map<number, Agg>();
  const ensure = (teamNumber: number, name?: string) => {
    let row = map.get(teamNumber);
    if (!row) {
      row = {
        teamNumber,
        name: name || `Equipo ${teamNumber}`,
        eventsPlayed: 0,
        matchesPlayed: 0,
        wins: 0,
        losses: 0,
        ties: 0,
        scoreSum: 0,
        scoreCount: 0,
        bestAllianceScore: null,
        marginSum: 0,
        marginCount: 0,
        awards: 0,
        top5Finishes: 0,
        rankSum: 0,
        rankCount: 0,
        bestRank: null,
      };
      map.set(teamNumber, row);
    } else if (name && (!row.name || row.name.startsWith("Equipo "))) {
      row.name = name;
    }
    return row;
  };

  for (const d of details) {
    if (!d) continue;

    const nameByNumber = new Map<number, string>();
    for (const t of d.teams) nameByNumber.set(t.teamNumber, teamDisplayName(t));

    // mark event participation from team list / rankings / matches
    const participants = new Set<number>();
    for (const t of d.teams) participants.add(t.teamNumber);
    for (const r of d.rankings) participants.add(r.teamNumber);
    for (const m of d.matches) for (const mt of m.teams || []) participants.add(mt.teamNumber);
    for (const n of participants) ensure(n, nameByNumber.get(n)).eventsPlayed += 1;

    for (const r of d.rankings) {
      const row = ensure(r.teamNumber, nameByNumber.get(r.teamNumber) || r.teamName);
      if (typeof r.rank === "number") {
        row.rankSum += r.rank;
        row.rankCount += 1;
        if (row.bestRank == null || r.rank < row.bestRank) row.bestRank = r.rank;
        if (r.rank <= 5) row.top5Finishes += 1;
      }
    }

    for (const a of d.awards) {
      if (typeof a.teamNumber === "number") {
        const row = ensure(a.teamNumber, nameByNumber.get(a.teamNumber) || a.fullTeamName || undefined);
        row.awards += 1;
      }
    }

    for (const m of d.matches) {
      const red = m.scoreRedFinal;
      const blue = m.scoreBlueFinal;
      if (red == null || blue == null) continue;
      for (const mt of m.teams || []) {
        const side = (mt.station || "").toLowerCase().startsWith("red")
          ? "red"
          : (mt.station || "").toLowerCase().startsWith("blue")
            ? "blue"
            : null;
        if (!side) continue;
        const row = ensure(mt.teamNumber, nameByNumber.get(mt.teamNumber));
        row.matchesPlayed += 1;
        const forScore = side === "red" ? red : blue;
        const against = side === "red" ? blue : red;
        row.scoreSum += forScore;
        row.scoreCount += 1;
        row.marginSum += forScore - against;
        row.marginCount += 1;
        if (row.bestAllianceScore == null || forScore > row.bestAllianceScore) row.bestAllianceScore = forScore;
        if (forScore > against) row.wins += 1;
        else if (forScore < against) row.losses += 1;
        else row.ties += 1;
      }
    }
  }

  const rows: LeaderboardRow[] = [...map.values()]
    .map((r) => ({
      teamNumber: r.teamNumber,
      name: r.name,
      eventsPlayed: r.eventsPlayed,
      matchesPlayed: r.matchesPlayed,
      wins: r.wins,
      losses: r.losses,
      ties: r.ties,
      winRate: r.matchesPlayed > 0 ? r.wins / r.matchesPlayed : null,
      avgAllianceScore: r.scoreCount > 0 ? r.scoreSum / r.scoreCount : null,
      bestAllianceScore: r.bestAllianceScore,
      avgMargin: r.marginCount > 0 ? r.marginSum / r.marginCount : null,
      awards: r.awards,
      top5Finishes: r.top5Finishes,
      bestRank: r.bestRank,
      avgRank: r.rankCount > 0 ? r.rankSum / r.rankCount : null,
    }))
    .sort((a, b) => {
      const ar = a.avgRank ?? 9999;
      const br = b.avgRank ?? 9999;
      if (ar !== br) return ar - br;
      const aw = a.winRate ?? -1;
      const bw = b.winRate ?? -1;
      if (bw !== aw) return bw - aw;
      return (b.avgAllianceScore ?? -1) - (a.avgAllianceScore ?? -1);
    });

  return { season, eventsCount: events.length, rows };
}


async function getSeasonTeamsIndex(season = getSeason()): Promise<FtcTeam[]> {
  // Fast Mexico index: collect teams from Mexico regional events (not the whole world).
  const events = await getMexicoRegionalEvents(season).catch(() => [] as FtcEvent[]);
  if (events.length === 0) return [];

  const results = await Promise.all(
    events.map((event) =>
      fetchJson<{ teams?: FtcTeam[] }>(`/${season}/teams?eventCode=${encodeURIComponent(event.code)}`, 9000, { allow404: true })
        .then((d) => d?.teams ?? [])
        .catch(() => [] as FtcTeam[]),
    ),
  );

  const byNumber = new Map<number, FtcTeam>();
  for (const list of results) {
    for (const t of list) {
      if (!t || typeof t.teamNumber !== "number") continue;
      if (!byNumber.has(t.teamNumber)) byNumber.set(t.teamNumber, t);
    }
  }
  return [...byNumber.values()];
}

export async function getMexicoTeams(season = getSeason()): Promise<FtcTeam[]> {
  const teams = await getSeasonTeamsIndex(season);
  return teams
    .filter((t) => {
      const country = (t.country || "").toLowerCase();
      return !country || country.includes("mex") || country.includes("méx");
    })
    .sort((a, b) => a.teamNumber - b.teamNumber);
}

let mexicoTeamsCache: { expires: number; teams: FtcTeam[] } | null = null;
let mexicoTeamsInflight: Promise<FtcTeam[]> | null = null;

async function getMexicoTeamsAllRecent(season = getSeason()): Promise<FtcTeam[]> {
  const now = Date.now();
  if (mexicoTeamsCache && mexicoTeamsCache.expires > now) return mexicoTeamsCache.teams;
  if (mexicoTeamsInflight) return mexicoTeamsInflight;

  mexicoTeamsInflight = (async () => {
    const current = Number(season) || Number(getSeason());
    const seasonsToSearch = [String(current), String(current - 1), String(current - 2), String(current - 3)]
      .filter((v, i, arr) => arr.indexOf(v) === i);
    const lists = await Promise.all(seasonsToSearch.map((y) => getMexicoTeams(y).catch(() => [] as FtcTeam[])));
    const byNumber = new Map<number, FtcTeam>();
    for (const list of lists) {
      for (const t of list) {
        if (!byNumber.has(t.teamNumber)) byNumber.set(t.teamNumber, t);
      }
    }
    const merged = [...byNumber.values()].sort((a, b) => a.teamNumber - b.teamNumber);
    mexicoTeamsCache = { expires: Date.now() + CACHE_TTL_MS, teams: merged };
    return merged;
  })().finally(() => {
    mexicoTeamsInflight = null;
  });

  return mexicoTeamsInflight;
}

export async function searchTeams(
  query: string,
  season = getSeason(),
  limit = 8,
): Promise<FtcTeam[]> {
  const q = query.trim();
  if (!q) return [];

  // Fast path: numeric prefix/contains over Mexico teams index.
  const numeric = /^\d+$/.test(q);
  if (numeric) {
    const teams = await getMexicoTeamsAllRecent(season);
    const fromIndex = teams
      .filter((t) => String(t.teamNumber).startsWith(q) || String(t.teamNumber).includes(q))
      .sort((a, b) => {
        const as = String(a.teamNumber).startsWith(q) ? 0 : 1;
        const bs = String(b.teamNumber).startsWith(q) ? 0 : 1;
        if (as !== bs) return as - bs;
        return a.teamNumber - b.teamNumber;
      })
      .slice(0, limit);
    if (fromIndex.length > 0) return fromIndex;

    // Fallback: direct number lookup (useful for teams outside recent MX index).
    const exact = Number(q);
    if (Number.isFinite(exact) && exact > 0) {
      const team = await resolveTeam(exact);
      if (team) {
        const country = (team.country || "").toLowerCase();
        if (country.includes("mex") || country.includes("méx")) return [team];
      }
    }
    return [];
  }

  // Fast name path: try Mexico index first (instant after warmup), then fall back to
  // direct API name lookup in recent seasons (limited) to avoid scanning the world.
  const teams = await getMexicoTeamsAllRecent(season);
  const nq = normalizeText(q);
  const scored = teams
    .map((t) => {
      const short = normalizeText(t.nameShort || "");
      const full = normalizeText(t.nameFull || "");
      const school = normalizeText(t.schoolName || "");
      const city = normalizeText(t.city || "");
      let score = 0;
      if (short === nq || full === nq) score += 100;
      if (short.startsWith(nq) || full.startsWith(nq)) score += 50;
      if (short.includes(nq)) score += 30;
      if (full.includes(nq)) score += 20;
      if (school.includes(nq)) score += 10;
      if (city.includes(nq)) score += 5;
      if (score > 0) score += Math.max(0, 10 - Math.floor(short.length / 10));
      return { t, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.t.teamNumber - b.t.teamNumber)
    .slice(0, limit)
    .map((x) => x.t);

  if (scored.length > 0 || q.length < 3) return scored;

  // Fallback: ask API by name for recent seasons, keep only Mexico teams.
  const current = Number(season) || Number(getSeason());
  const seasonsToSearch = [String(current), String(current - 1), String(current - 2)]
    .filter((v, i, arr) => arr.indexOf(v) === i);
  const nameResults = await Promise.all(
    seasonsToSearch.map((y) =>
      fetchJson<{ teams?: FtcTeam[] }>(`/${y}/teams?teamName=${encodeURIComponent(q)}`, 9000, { allow404: true })
        .then((d) => d?.teams ?? [])
        .catch(() => [] as FtcTeam[]),
    ),
  );
  const byNumber = new Map<number, FtcTeam>();
  for (const list of nameResults) {
    for (const t of list) {
      const country = (t.country || "").toLowerCase();
      if (!country.includes("mex") && !country.includes("méx")) continue;
      if (!byNumber.has(t.teamNumber)) byNumber.set(t.teamNumber, t);
    }
  }
  return [...byNumber.values()].slice(0, limit);
}

export async function getTeamByNumber(season: string, teamNumber: number): Promise<FtcTeam | null> {
  const data = await fetchJson<{ teams?: FtcTeam[] }>(`/${season}/teams?teamNumber=${encodeURIComponent(String(teamNumber))}`, 9000, { allow404: true });
  const team = data?.teams?.[0];
  return team ?? null;
}

export async function resolveTeam(teamNumber: number): Promise<FtcTeam | null> {
  const current = Number(getSeason());
  for (let y = current; y >= 2019; y--) {
    const team = await getTeamByNumber(String(y), teamNumber);
    if (team) return team;
  }
  return null;
}

export async function getTeamEvents(season: string, teamNumber: number): Promise<FtcEvent[]> {
  const data = await fetchJson<{ events?: FtcEvent[] }>(`/${season}/events?teamNumber=${encodeURIComponent(String(teamNumber))}`, 9000, { allow404: true });
  const events = data?.events ?? [];
  return events.slice().sort((a, b) => {
    const da = a.dateStart ? Date.parse(a.dateStart) : 0;
    const db = b.dateStart ? Date.parse(b.dateStart) : 0;
    return da - db;
  });
}

function teamStationSide(station: string | undefined): "red" | "blue" | null {
  const s = (station || "").toLowerCase();
  if (s.startsWith("red")) return "red";
  if (s.startsWith("blue")) return "blue";
  return null;
}

function emptyTeamTotals(): TeamProfile["totals"] {
  return {
    eventsPlayed: 0,
    wins: 0,
    losses: 0,
    ties: 0,
    matchesPlayed: 0,
    qualWins: 0,
    qualLosses: 0,
    qualTies: 0,
    playoffWins: 0,
    playoffLosses: 0,
    playoffTies: 0,
    avgAllianceScore: null,
    bestAllianceScore: null,
    avgMargin: null,
    awardsCount: 0,
    topAward: null,
  };
}

export async function getTeamProfileAllTime(teamNumber: number): Promise<TeamProfile> {
  const team = await resolveTeam(teamNumber);
  const current = Number(getSeason());
  const start = Math.max(2019, team?.rookieYear ? Number(team.rookieYear) : 2019);
  const seasons: string[] = [];
  for (let y = start; y <= current; y++) seasons.push(String(y));

  const seasonEvents = await Promise.all(
    seasons.map(async (season) => ({ season, events: await getTeamEvents(season, teamNumber) })),
  );

  const eventPairs = seasonEvents.flatMap(({ season, events }) => events.map((event) => ({ season, event })));

  const details = await Promise.all(
    eventPairs.map(async ({ season, event }) => {
      const [matchesRes, rankingsRes, awardsRes, alliancesRes] = await Promise.all([
        fetchJson<{ matches?: FtcMatch[]; Matches?: FtcMatch[] }>(`/${season}/matches/${encodeURIComponent(event.code)}`, 9000, { allow404: true }),
        fetchJson<{ Rankings?: FtcRanking[]; rankings?: FtcRanking[] }>(`/${season}/rankings/${encodeURIComponent(event.code)}`, 9000, { allow404: true }),
        fetchJson<{ awards?: FtcAward[]; Awards?: FtcAward[] }>(`/${season}/awards/${encodeURIComponent(event.code)}`, 9000, { allow404: true }),
        fetchJson<{ alliances?: FtcAlliance[]; Alliances?: FtcAlliance[] }>(`/${season}/alliances/${encodeURIComponent(event.code)}`, 9000, { allow404: true }),
      ]);

      const matches = (((matchesRes as any)?.matches ?? (matchesRes as any)?.Matches ?? []) as FtcMatch[])
        .filter((m) => (m.teams || []).some((t) => t.teamNumber === teamNumber))
        .sort(compareMatches);
      const rankings = (((rankingsRes as any)?.Rankings ?? (rankingsRes as any)?.rankings ?? []) as FtcRanking[]);
      const awards = (((awardsRes as any)?.awards ?? (awardsRes as any)?.Awards ?? []) as FtcAward[])
        .filter((a) => a.teamNumber === teamNumber);
      const alliances = (((alliancesRes as any)?.alliances ?? (alliancesRes as any)?.Alliances ?? []) as FtcAlliance[]);
      const alliance = alliances.find((a) =>
        [a.captain, a.round1, a.round2, a.round3, a.backup].some((s) => s?.teamNumber === teamNumber),
      ) ?? null;
      const rank = rankings.find((r) => r.teamNumber === teamNumber) ?? null;

      return { season, event, rank, awards, matches, alliance } satisfies TeamEventSummary;
    }),
  );

  details.sort((a, b) => {
    const da = a.event.dateStart ? Date.parse(a.event.dateStart) : 0;
    const db = b.event.dateStart ? Date.parse(b.event.dateStart) : 0;
    if (da !== db) return da - db;
    return a.season.localeCompare(b.season);
  });

  const totals = emptyTeamTotals();
  let scoreSum = 0;
  let scoreCount = 0;
  let marginSum = 0;
  let marginCount = 0;
  let topAward: string | null = null;
  const awardPriority = (name: string) => {
    const n = name.toLowerCase();
    if (n.includes("inspire")) return 100;
    if (n.includes("winning alliance") || n.includes("captain")) return 90;
    if (n.includes("finalist")) return 80;
    if (n.includes("innovate")) return 70;
    if (n.includes("control")) return 65;
    if (n.includes("motivate")) return 60;
    if (n.includes("design")) return 55;
    if (n.includes("think")) return 50;
    if (n.includes("connect")) return 45;
    return 10;
  };

  for (const d of details) {
    totals.awardsCount += d.awards.length;
    for (const a of d.awards) {
      if (!topAward || awardPriority(a.name) > awardPriority(topAward)) topAward = a.name;
    }

    for (const m of d.matches) {
      const station = (m.teams || []).find((t) => t.teamNumber === teamNumber)?.station;
      const side = teamStationSide(station);
      const red = m.scoreRedFinal;
      const blue = m.scoreBlueFinal;
      if (!side || red == null || blue == null) continue;
      totals.matchesPlayed++;
      const forScore = side === "red" ? red : blue;
      const againstScore = side === "red" ? blue : red;
      scoreSum += forScore;
      scoreCount++;
      if (totals.bestAllianceScore == null || forScore > totals.bestAllianceScore) totals.bestAllianceScore = forScore;
      marginSum += forScore - againstScore;
      marginCount++;

      const level = (m.tournamentLevel || "").toLowerCase();
      const isPlayoff = level.includes("playoff");
      if (forScore > againstScore) {
        totals.wins++;
        if (isPlayoff) totals.playoffWins++; else totals.qualWins++;
      } else if (forScore < againstScore) {
        totals.losses++;
        if (isPlayoff) totals.playoffLosses++; else totals.qualLosses++;
      } else {
        totals.ties++;
        if (isPlayoff) totals.playoffTies++; else totals.qualTies++;
      }
    }
  }

  totals.eventsPlayed = details.length;
  totals.avgAllianceScore = scoreCount ? scoreSum / scoreCount : null;
  totals.avgMargin = marginCount ? marginSum / marginCount : null;
  totals.topAward = topAward;

  const seasonsPlayed = [...new Set(details.map((d) => d.season))].sort();

  return {
    team,
    seasons: seasonsPlayed,
    events: details,
    totals,
  };
}

// Backward-compatible season-scoped profile (kept for internal use if needed).
export async function getTeamProfile(season: string, teamNumber: number): Promise<TeamProfile> {
  const all = await getTeamProfileAllTime(teamNumber);
  const filtered = all.events.filter((e) => e.season === season);
  // recompute totals for season only
  const recomputed = await getTeamProfileAllTime(teamNumber); // cheap if cached
  const details = recomputed.events.filter((e) => e.season === season);
  // build season-only totals by reusing logic through a tiny local reduction
  const totals = emptyTeamTotals();
  let scoreSum = 0, scoreCount = 0, marginSum = 0, marginCount = 0;
  let topAward: string | null = null;
  const awardPriority = (name: string) => {
    const n = name.toLowerCase();
    if (n.includes("inspire")) return 100;
    if (n.includes("winning alliance") || n.includes("captain")) return 90;
    if (n.includes("finalist")) return 80;
    if (n.includes("innovate")) return 70;
    if (n.includes("control")) return 65;
    if (n.includes("motivate")) return 60;
    if (n.includes("design")) return 55;
    if (n.includes("think")) return 50;
    if (n.includes("connect")) return 45;
    return 10;
  };
  for (const d of details) {
    totals.awardsCount += d.awards.length;
    for (const a of d.awards) { if (!topAward || awardPriority(a.name) > awardPriority(topAward)) topAward = a.name; }
    for (const m of d.matches) {
      const station = (m.teams || []).find((t) => t.teamNumber === teamNumber)?.station;
      const side = teamStationSide(station);
      const red = m.scoreRedFinal; const blue = m.scoreBlueFinal;
      if (!side || red == null || blue == null) continue;
      totals.matchesPlayed++;
      const forScore = side === "red" ? red : blue;
      const againstScore = side === "red" ? blue : red;
      scoreSum += forScore; scoreCount++;
      if (totals.bestAllianceScore == null || forScore > totals.bestAllianceScore) totals.bestAllianceScore = forScore;
      marginSum += forScore - againstScore; marginCount++;
      const isPlayoff = (m.tournamentLevel || "").toLowerCase().includes("playoff");
      if (forScore > againstScore) { totals.wins++; if (isPlayoff) totals.playoffWins++; else totals.qualWins++; }
      else if (forScore < againstScore) { totals.losses++; if (isPlayoff) totals.playoffLosses++; else totals.qualLosses++; }
      else { totals.ties++; if (isPlayoff) totals.playoffTies++; else totals.qualTies++; }
    }
  }
  totals.eventsPlayed = details.length;
  totals.avgAllianceScore = scoreCount ? scoreSum / scoreCount : null;
  totals.avgMargin = marginCount ? marginSum / marginCount : null;
  totals.topAward = topAward;
  return { team: all.team, seasons: [season], events: details, totals };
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
    .sort(compareAwards);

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
