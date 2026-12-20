// src/lib/predict/match-predictor.ts
import { blankProfile, buildModel, type ModelOptions } from './model';
import { explainAlliance, explainMatch } from './analysis';
import type {
  AllianceForecast,
  AlliancePrediction,
  Edge,
  MatchRecord,
  Model,
  Pair,
  Prediction,
  TeamProfile,
} from './types';

const Z80 = 1.2816; // z para un intervalo central del 80%

/** CDF de la normal estándar (aproximación de erf de Abramowitz-Stegun). */
export function normalCdf(z: number): number {
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const poly = ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t;
  const erf = 1 - poly * Math.exp(-x * x);
  return z >= 0 ? 0.5 * (1 + erf) : 0.5 * (1 - erf);
}

const prof = (model: Model, t: number): TeamProfile => model.profiles.get(t) ?? blankProfile(t, model.priors);

/** Puntaje esperado de una alianza. Si no hay rival (opp = null) se asume un rival promedio. */
function side(model: Model, own: Pair, opp: Pair | null): AlliancePrediction {
  const ps = own.map((t) => prof(model, t));
  const sum = (f: (p: TeamProfile) => number) => ps.reduce((s, p) => s + f(p), 0);

  const foulsFromOpponent = opp
    ? opp.reduce((s, t) => s + prof(model, t).ratings.fouls, 0) // faltas que cometen los rivales
    : 2 * model.priors.fouls; // rival promedio

  const breakdown = {
    auto: sum((p) => p.ratings.auto),
    teleop: sum((p) => p.ratings.teleop),
    endgame: sum((p) => p.ratings.endgame),
    foulsFromOpponent,
  };
  const total = breakdown.auto + breakdown.teleop + breakdown.endgame + breakdown.foulsFromOpponent;

  const lowData = [...own, ...(opp ?? [])].filter((t) => !prof(model, t).reliable).length;
  const sigma = model.sigma * Math.sqrt(1 + 0.15 * lowData);

  return {
    teams: own,
    breakdown,
    total,
    range: { low: Math.max(0, total - Z80 * sigma), high: total + Z80 * sigma },
    perTeam: ps.map((p) => ({
      team: p.team,
      auto: p.ratings.auto,
      teleop: p.ratings.teleop,
      endgame: p.ratings.endgame,
      total: p.total,
    })),
  };
}

/**
 * MODO 1 — 2 equipos: ¿cuántos puntos puede hacer esta alianza?
 * Desglosado por autónomo / teleop / endgame, más lo que se llevaría por faltas de un rival promedio.
 */
export function predictAlliance(model: Model, teams: Pair): AllianceForecast {
  const base = side(model, teams, null);
  const low = teams.filter((t) => !prof(model, t).reliable);
  const profiles = Object.fromEntries(teams.map((t) => [t, prof(model, t)]));

  return {
    ...base,
    analysis: explainAlliance(base, model, profiles),
    confidence: low.length === 0 ? 'alta' : low.length === 1 ? 'media' : 'baja',
    warnings: [
      ...low.map((t) => `Equipo ${t}: solo ${prof(model, t).matches} matches de datos, estimación poco fiable.`),
      'Los puntos por faltas asumen un rival promedio.',
    ],
    profiles,
  };
}

/**
 * MODO 2 — 4 equipos: ¿quién gana, por cuánto y con qué score final cada alianza?
 * Incluye quién domina cada componente (auto, teleop, endgame, faltas).
 */
export function predictMatch(model: Model, red: Pair, blue: Pair): Prediction {
  const r = side(model, red, blue);
  const b = side(model, blue, red);
  const margin = r.total - b.total;

  const all = [...red, ...blue];
  const lowData = all.filter((t) => !prof(model, t).reliable).length;
  const sigmaMargin = Math.SQRT2 * model.sigma * Math.sqrt(1 + 0.15 * lowData);
  const pRed = normalCdf(margin / Math.max(sigmaMargin, 1e-6));

  const top = Math.max(pRed, 1 - pRed);
  let confidence: Prediction['confidence'] = top >= 0.75 ? 'alta' : top >= 0.6 ? 'media' : 'baja';
  if (lowData >= 1 && confidence === 'alta') confidence = 'media';
  if (lowData >= 2) confidence = 'baja';

  const edge = (d: number): Edge => ({ diff: d, leader: Math.abs(d) < 1 ? 'even' : d > 0 ? 'red' : 'blue' });

  const warnings: string[] = [];
  for (const t of all) {
    const p = prof(model, t);
    if (!p.reliable) warnings.push(`Equipo ${t}: solo ${p.matches} matches de datos, estimación poco fiable.`);
  }
  if (model.nMatches < 30) warnings.push('Hay pocos matches en total; el modelo puede estar muy sesgado.');

  const profiles = Object.fromEntries(all.map((t) => [t, prof(model, t)]));

  return {
    red: r,
    blue: b,
    margin,
    pRed,
    pBlue: 1 - pRed,
    winner: top < 0.52 ? 'toss-up' : pRed > 0.5 ? 'red' : 'blue',
    confidence,
    edges: {
      auto: edge(r.breakdown.auto - b.breakdown.auto),
      teleop: edge(r.breakdown.teleop - b.breakdown.teleop),
      endgame: edge(r.breakdown.endgame - b.breakdown.endgame),
      fouls: edge(r.breakdown.foulsFromOpponent - b.breakdown.foulsFromOpponent),
    },
    analysis: explainMatch({ red: r, blue: b, margin, pRed, sigmaMargin, profiles }),
    warnings,
    profiles,
  };
}

/**
 * Backtest cronológico: para cada día, entrena SOLO con matches de días anteriores y predice los de ese día.
 * Úsalo para afinar lambda / halfLifeDays / sigmaScale.
 */
export function backtest(matches: MatchRecord[], opts: ModelOptions & { warmup?: number } = {}) {
  const sorted = [...matches].sort((a, b) => a.date - b.date);
  const warmup = opts.warmup ?? 40;
  const dayOf = (m: MatchRecord) => Math.floor(m.date / 864e5);
  const days = [...new Set(sorted.map(dayOf))];

  let n = 0, correct = 0, logLoss = 0, brier = 0, mae = 0, inRange = 0, nAl = 0;
  const bins = Array.from({ length: 10 }, () => ({ n: 0, wins: 0, p: 0 }));

  for (const day of days) {
    const train = sorted.filter((m) => dayOf(m) < day);
    if (train.length < warmup) continue;
    const model = buildModel(train, { ...opts, today: day * 864e5 });

    for (const m of sorted.filter((x) => dayOf(x) === day)) {
      const pred = predictMatch(model, m.red.teams, m.blue.teams);

      // cobertura del intervalo 80% (debería rondar 0.80)
      for (const [al, real] of [[pred.red, m.redFinal], [pred.blue, m.blueFinal]] as const) {
        nAl++;
        if (real >= al.range.low && real <= al.range.high) inRange++;
      }

      if (m.redFinal === m.blueFinal) continue;
      const redWon = m.redFinal > m.blueFinal ? 1 : 0;
      const p = Math.min(0.98, Math.max(0.02, pred.pRed));

      n++;
      if ((pred.pRed > 0.5 ? 1 : 0) === redWon) correct++;
      logLoss += -(redWon * Math.log(p) + (1 - redWon) * Math.log(1 - p));
      brier += (p - redWon) ** 2;
      mae += Math.abs(pred.margin - (m.redFinal - m.blueFinal));

      const bin = bins[Math.min(9, Math.floor(pred.pRed * 10))];
      bin.n++;
      bin.wins += redWon;
      bin.p += pred.pRed;
    }
  }

  return {
    n,
    accuracy: n ? correct / n : NaN,
    logLoss: n ? logLoss / n : NaN, // baseline "50/50" = 0.693; menor es mejor
    brier: n ? brier / n : NaN, // baseline = 0.25; menor es mejor
    marginMAE: n ? mae / n : NaN, // error medio del margen en puntos
    rangeCoverage: nAl ? inRange / nAl : NaN, // % de scores reales dentro del intervalo 80%
    calibration: bins
      .filter((b) => b.n > 0)
      .map((b) => ({ avgPredicted: b.p / b.n, actualWinRate: b.wins / b.n, n: b.n })),
  };
}