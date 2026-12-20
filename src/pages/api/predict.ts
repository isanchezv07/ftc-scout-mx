// src/pages/api/predict.ts (match predictor)
//
// MODO 1 (2 equipos)  → score esperado de la alianza, desglosado:
//   GET /api/predict?season=2025&teams=25668,16818
//
// MODO 2 (4 equipos)  → quién gana, margen y score de cada alianza, desglosado:
//   GET /api/predict?season=2025&red=25668,1111&blue=16818,2222
//
// Opcional en ambos: &event=CODIGO (le da más peso a los matches del evento actual)
// Atajo modo 2: &event=CODIGO&team=25668 → toma tu próximo match del schedule.
import type { APIRoute } from 'astro';
import { getNextMatch, loadMatchesForTeams } from '../../lib/predict/ftc';
import { buildModel } from '../../lib/predict/model';
import { predictAlliance, predictMatch } from '../../lib/predict/match-predictor';
import type { Pair } from '../../lib/predict/types';

export const prerender = false; // requiere output: 'server' con adapter

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

const parsePair = (s: string | null): Pair | null => {
  const p = (s ?? '').split(',').map((x) => Number(x.trim()));
  return p.length === 2 && p.every((n) => Number.isInteger(n) && n > 0) && p[0] !== p[1] ? (p as Pair) : null;
};

export const GET: APIRoute = async ({ url }) => {
  try {
    const q = url.searchParams;
    const season = Number(q.get('season'));
    const event = q.get('event') ?? undefined;
    if (!season) return json({ error: 'Falta season (ej. 2025)' }, 400);

    // ── MODO 1: 2 equipos ──
    const teams = parsePair(q.get('teams'));
    if (teams) {
      const matches = await loadMatchesForTeams(season, teams, { currentEvent: event });
      const model = buildModel(matches);
      return json({ mode: 'alliance', matchesUsed: model.nMatches, forecast: predictAlliance(model, teams) });
    }

    // ── MODO 2: 4 equipos ──
    let red = parsePair(q.get('red'));
    let blue = parsePair(q.get('blue'));
    let matchInfo: unknown = null;

    if ((!red || !blue) && event && q.get('team')) {
      const next = await getNextMatch(season, event, Number(q.get('team')));
      if (!next) return json({ error: 'No hay próximos matches en el schedule' }, 404);
      red = next.red.length === 2 ? (next.red as Pair) : null;
      blue = next.blue.length === 2 ? (next.blue as Pair) : null;
      matchInfo = { matchNumber: next.matchNumber, startTime: next.startTime };
    }
    if (!red || !blue) {
      return json({ error: 'Usa teams=a,b (2 equipos) o red=a,b&blue=c,d (4 equipos). No repitas equipos.' }, 400);
    }
    if (new Set([...red, ...blue]).size !== 4) return json({ error: 'Los 4 equipos deben ser distintos' }, 400);

    const matches = await loadMatchesForTeams(season, [...red, ...blue], { currentEvent: event });
    const model = buildModel(matches);
    return json({ mode: 'match', match: matchInfo, matchesUsed: model.nMatches, prediction: predictMatch(model, red, blue) });
  } catch (e) {
    return json({ error: (e as Error).message }, 500);
  }
};
