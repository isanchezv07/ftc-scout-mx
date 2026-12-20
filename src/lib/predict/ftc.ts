// src/lib/predictor/ftc.ts
// Solo para código de SERVIDOR (endpoints de Astro / frontmatter). Nunca lo importes en un <script> del cliente:
// expondrías tu token.
import type { Comps, MatchRecord, Pair } from './types';

const BASE = 'https://ftc-api.firstinspires.org/v2.0';

/**
 * IMPORTANTE: Vite/Astro solo reemplaza accesos ESTÁTICOS como import.meta.env.X en el build de producción.
 * Un acceso dinámico (import.meta.env[k]) funciona en `astro dev` pero puede venir vacío con `astro build`.
 */
const getCreds = () => {
  let user: string | undefined;
  let token: string | undefined;
  try {
    user = import.meta.env.FIRST_USERNAME || import.meta.env.FTC_USERNAME || import.meta.env.FTC_API_USER;
    token = import.meta.env.FIRST_AUTH_TOKEN || import.meta.env.FTC_TOKEN || import.meta.env.FTC_API_TOKEN;
  } catch {
    /* fuera de Vite (tests/scripts): se usa process.env */
  }
  const penv = (globalThis as any).process?.env as Record<string, string | undefined> | undefined;
  if (penv) {
    user ||= penv.FIRST_USERNAME || penv.FTC_USERNAME || penv.FTC_API_USER;
    token ||= penv.FIRST_AUTH_TOKEN || penv.FTC_TOKEN || penv.FTC_API_TOKEN;
  }
  return { user, token };
};

// ───────────────────────── Extracción de puntos por componente ─────────────────────────
// Los nombres de campos de /scores cambian cada temporada, así que NO dependemos de adivinarlos:
//  - auto   = autoPoints (o scoreRedAuto del match como respaldo)
//  - fouls  = foulPointsCommitted (puntos que esa alianza regala al rival)
//  - teleop+endgame = marcador oficial − auto − faltas que le regaló el rival   (siempre cuadra con el score final)
//  - endgame se separa SOLO si se detecta un campo de endgame (o lo pones tú en ENDGAME_KEYS_OVERRIDE)
// Corre /api/predict-debug?event=CODIGO en `astro dev` para ver qué campos trae tu juego.

/** Si ya sabes los campos de endgame de esta temporada, ponlos aquí. Ej: ['endgamePoints'] */
const ENDGAME_KEYS_OVERRIDE: string[] | null = null;
const ENDGAME_HINT = /(endgame|park|ascent|hang|climb|latch|base|lift)/i;

const has = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const num = (v: unknown) => (has(v) ? v : 0);

export function detectEndgameKeys(a: any): string[] {
  if (ENDGAME_KEYS_OVERRIDE) return ENDGAME_KEYS_OVERRIDE;
  if (!a || typeof a !== 'object') return [];
  return Object.keys(a).filter(
    (k) =>
      has(a[k]) &&
      /points?$/i.test(k) &&
      /^(teleop|endgame)/i.test(k) &&
      ENDGAME_HINT.test(k) &&
      !/^teleopPoints$/i.test(k) &&
      !/total|foul|penalt/i.test(k),
  );
}

export const foulsCommitted = (a: any) => num(a?.foulPointsCommitted ?? a?.penaltyPointsCommitted);

/** own/opp = objetos de alianza del endpoint /scores (pueden faltar); final = marcador oficial de own. */
export function buildComps(own: any, opp: any, final: number, fallbackAuto: number): Comps {
  const auto = has(own?.autoPoints) ? own.autoPoints : fallbackAuto;
  const rest = final - auto - foulsCommitted(opp); // teleop + endgame
  const eg = detectEndgameKeys(own).reduce((s, k) => s + num(own[k]), 0);
  const endgame = eg > 0 && eg <= rest ? eg : 0; // si no cuadra, no lo separamos
  return { auto, teleop: Math.max(0, rest - endgame), endgame, fouls: foulsCommitted(own) };
}
// ─────────────────────────────────────────────────────────────────────────────────────────────

const cache = new Map<string, { t: number; data: any }>();

export async function api<T = any>(path: string, ttlMs = 5 * 60_000): Promise<T | null> {
  const hit = cache.get(path);
  if (ttlMs > 0 && hit && Date.now() - hit.t < ttlMs) return hit.data;

  const { user, token } = getCreds();
  if (!user || !token) throw new Error('Faltan credenciales FTC API (FTC_USERNAME / FTC_TOKEN) en tu .env');

  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(BASE + path, {
      headers: { Authorization: 'Basic ' + btoa(`${user}:${token}`), Accept: 'application/json' },
    });
    if (res.status === 429 || res.status >= 500) {
      await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
      continue;
    }
    if (res.status === 400 || res.status === 404) return null; // evento sin datos todavía
    if (!res.ok) throw new Error(`FTC API ${res.status} en ${path}`);
    const data = await res.json();
    cache.set(path, { t: Date.now(), data });
    return data;
  }
  throw new Error(`FTC API no respondió bien en ${path}`);
}

async function mapPool<T, R>(items: T[], limit: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (i < items.length) {
        const k = i++;
        out[k] = await fn(items[k]);
      }
    }),
  );
  return out;
}

/** Baja matches + desglose de puntos de un evento y los junta en MatchRecords. */
export async function loadEventMatches(
  season: number,
  eventCode: string,
  eventDate: number,
  weight = 1,
): Promise<MatchRecord[]> {
  const [m, sq, sp] = await Promise.all([
    api(`/${season}/matches/${eventCode}`),
    api(`/${season}/scores/${eventCode}/qual`),
    api(`/${season}/scores/${eventCode}/playoff`),
  ]);

  const scoreMap = new Map<string, any>();
  for (const [tag, res] of [['q', sq], ['p', sp]] as const) {
    for (const ms of res?.matchScores ?? []) {
      scoreMap.set(`${tag}-${ms.matchSeries ?? 0}-${ms.matchNumber}`, ms);
    }
  }

  const out: MatchRecord[] = [];
  for (const match of m?.matches ?? []) {
    if (match.scoreRedFinal == null || match.scoreBlueFinal == null) continue; // no jugado

    const tag = String(match.tournamentLevel ?? '').toUpperCase().startsWith('Q') ? 'q' : 'p';
    const ms = scoreMap.get(`${tag}-${match.series ?? 0}-${match.matchNumber}`);
    const redA = ms?.alliances?.find((a: any) => a.alliance === 'Red');
    const blueA = ms?.alliances?.find((a: any) => a.alliance === 'Blue');

    const onField = (color: string) =>
      (match.teams ?? [])
        .filter((t: any) => String(t.station).startsWith(color) && t.onField !== false)
        .map((t: any) => t.teamNumber as number);
    const rt = onField('Red');
    const bt = onField('Blue');
    if (rt.length !== 2 || bt.length !== 2) continue; // solo 2v2 completos

    const date = Date.parse(match.actualStartTime ?? match.postResultTime ?? '') || eventDate;

    out.push({
      key: `${eventCode}-${tag}-${match.series ?? 0}-${match.matchNumber}`,
      eventCode,
      date,
      weight,
      red: { teams: rt as Pair, comps: buildComps(redA, blueA, match.scoreRedFinal, num(match.scoreRedAuto)) },
      blue: { teams: bt as Pair, comps: buildComps(blueA, redA, match.scoreBlueFinal, num(match.scoreBlueAuto)) },
      redFinal: match.scoreRedFinal,
      blueFinal: match.scoreBlueFinal,
      hasBreakdown: !!(redA && blueA),
    });
  }
  return out;
}

/** Junta los eventos de todos los equipos dados (más el evento actual) y baja todos sus matches. */
export async function loadMatchesForTeams(
  season: number,
  teams: number[],
  opts: { currentEvent?: string; currentEventWeight?: number } = {},
): Promise<MatchRecord[]> {
  const events = new Map<string, number>(); // code -> fecha

  const lists = await mapPool(teams, 4, (t) => api(`/${season}/events?teamNumber=${t}`));
  for (const l of lists) {
    for (const e of l?.events ?? []) {
      events.set(e.code, Date.parse(e.dateEnd ?? e.dateStart ?? '') || Date.now());
    }
  }
  if (opts.currentEvent && !events.has(opts.currentEvent)) {
    const e = await api(`/${season}/events?eventCode=${opts.currentEvent}`);
    const ev = e?.events?.[0];
    events.set(opts.currentEvent, Date.parse(ev?.dateEnd ?? ev?.dateStart ?? '') || Date.now());
  }

  const codes = [...events.keys()];
  const perEvent = await mapPool(codes, 4, (code) =>
    loadEventMatches(
      season,
      code,
      events.get(code)!,
      code === opts.currentEvent ? (opts.currentEventWeight ?? 1.5) : 1,
    ),
  );
  return perEvent.flat();
}

/** Próximo match de qualification (no jugado) de un equipo en un evento. */
export async function getNextMatch(season: number, eventCode: string, team: number) {
  const [sched, played] = await Promise.all([
    api(`/${season}/schedule/${eventCode}/qual?teamNumber=${team}`, 0),
    api(`/${season}/matches/${eventCode}?teamNumber=${team}`, 0),
  ]);
  const done = new Set(
    (played?.matches ?? [])
      .filter((m: any) => m.scoreRedFinal != null)
      .map((m: any) => `${m.tournamentLevel}-${m.matchNumber}`),
  );
  const next = (sched?.schedule ?? [])
    .filter((s: any) => !done.has(`${s.tournamentLevel}-${s.matchNumber}`))
    .sort((a: any, b: any) => a.matchNumber - b.matchNumber)[0];
  if (!next) return null;

  const pick = (color: string) =>
    next.teams
      .filter((t: any) => String(t.station).startsWith(color))
      .sort((a: any, b: any) => String(a.station).localeCompare(String(b.station)))
      .map((t: any) => t.teamNumber);

  return {
    matchNumber: next.matchNumber as number,
    startTime: next.startTime as string | undefined,
    red: pick('Red') as number[],
    blue: pick('Blue') as number[],
  };
}