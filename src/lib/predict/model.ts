// src/lib/predictor/model.ts
// OPR por componente con ridge + peso por recencia. Sin dependencias.
import {
  COMPONENTS,
  type Comps,
  type Component,
  type MatchRecord,
  type Model,
  type Pair,
  type TeamProfile,
} from './types';

export interface ModelOptions {
  lambda?: number; // fuerza del ridge (más alto = más encoge hacia el promedio)
  halfLifeDays?: number; // un match de hace N días vale la mitad
  today?: number; // ms epoch (para backtest)
  minMatches?: number; // mínimo para considerar fiable a un equipo
  sigmaScale?: number; // inflar el error típico (sigma dentro de muestra es optimista)
}

interface Row {
  teams: Pair;
  y: number;
  w: number;
}

/** Resuelve A x = b (eliminación gaussiana con pivoteo). Modifica A y b. */
function solve(A: number[][], b: number[]): number[] {
  const n = b.length;
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]];
    [b[c], b[p]] = [b[p], b[c]];
    const d = A[c][c];
    for (let r = c + 1; r < n; r++) {
      const f = A[r][c] / d;
      if (!f) continue;
      for (let k = c; k < n; k++) A[r][k] -= f * A[c][k];
      b[r] -= f * b[c];
    }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = b[r];
    for (let k = r + 1; k < n; k++) s -= A[r][k] * x[k];
    x[r] = s / A[r][r];
  }
  return x;
}

/** Ridge ponderado: (AᵀWA + λI) x = AᵀW(y - 2μ). Cada fila tiene exactamente 2 equipos. */
function fitRidge(rows: Row[], idx: Map<number, number>, lambda: number) {
  const n = idx.size;
  const sw = rows.reduce((s, r) => s + r.w, 0);
  const mu = sw > 0 ? rows.reduce((s, r) => s + r.w * r.y, 0) / sw / 2 : 0;

  const N = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  const rhs = new Array<number>(n).fill(0);
  for (const r of rows) {
    const i = idx.get(r.teams[0])!;
    const j = idx.get(r.teams[1])!;
    const yc = r.y - 2 * mu;
    N[i][i] += r.w;
    N[j][j] += r.w;
    N[i][j] += r.w;
    N[j][i] += r.w;
    rhs[i] += r.w * yc;
    rhs[j] += r.w * yc;
  }
  for (let i = 0; i < n; i++) N[i][i] += lambda;

  const x = solve(N, rhs);
  return { mu, ratings: x.map((v) => v + mu) };
}

const mean = (a: number[]) => a.reduce((s, v) => s + v, 0) / a.length;
const std = (a: number[]) => {
  const m = mean(a);
  return Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / a.length);
};
/** Percentil 0-100 dentro de arr. null si no hay variación (todos iguales). */
const pctOf = (v: number, arr: number[]) =>
  arr.length === 0 || arr.every((x) => x === arr[0]) ? null : (100 * arr.filter((x) => x <= v).length) / arr.length;

export function blankProfile(team: number, priors: Comps): TeamProfile {
  return {
    team,
    matches: 0,
    reliable: false,
    ratings: { ...priors },
    total: priors.auto + priors.teleop + priors.endgame,
    defense: null,
    consistency: null,
    percentiles: { auto: null, teleop: null, endgame: null, defense: null, discipline: null, consistency: null },
    strengths: [],
    weaknesses: [],
  };
}

export function buildModel(matches: MatchRecord[], opts: ModelOptions = {}): Model {
  const lambda = opts.lambda ?? 3;
  const half = opts.halfLifeDays ?? 45;
  const today = opts.today ?? Date.now();
  const minM = opts.minMatches ?? 3;
  const sigmaScale = opts.sigmaScale ?? 1.15;

  const teams = [...new Set(matches.flatMap((m) => [...m.red.teams, ...m.blue.teams]))];
  const idx = new Map(teams.map((t, i) => [t, i]));

  // Una fila por alianza por match
  const als = matches.flatMap((m) => {
    const age = Math.max(0, (today - m.date) / 864e5);
    const w = m.weight * Math.pow(0.5, age / half);
    return [
      { teams: m.red.teams, opp: m.blue.teams, comps: m.red.comps, oppFouls: m.blue.comps.fouls, w },
      { teams: m.blue.teams, opp: m.red.teams, comps: m.blue.comps, oppFouls: m.red.comps.fouls, w },
    ];
  });

  const fits = {} as Record<Component, { mu: number; ratings: number[] }>;
  for (const c of COMPONENTS) {
    fits[c] = fitRidge(
      als.map((a) => ({ teams: a.teams, y: a.comps[c], w: a.w })),
      idx,
      lambda,
    );
  }
  const priors = Object.fromEntries(COMPONENTS.map((c) => [c, fits[c].mu])) as Comps;
  const r = (t: number, c: Component) => fits[c].ratings[idx.get(t)!];
  const totalOf = (t: number) => r(t, 'auto') + r(t, 'teleop') + r(t, 'endgame');

  // Conteo, residuales (para sigma y consistencia) y efecto defensivo
  const counts = new Map<number, number>();
  const teamRes = new Map<number, number[]>();
  const defDelta = new Map<number, number[]>();
  const push = (m: Map<number, number[]>, k: number, v: number) => (m.get(k)?.push(v) ?? m.set(k, [v]));
  let sse = 0;
  let sw = 0;

  for (const a of als) {
    const ownPred = a.teams.reduce((s, t) => s + totalOf(t), 0);
    const foulPred = a.opp.reduce((s, t) => s + r(t, 'fouls'), 0);
    const ownAct = a.comps.auto + a.comps.teleop + a.comps.endgame;
    const err = ownAct + a.oppFouls - (ownPred + foulPred);
    sse += a.w * err * err;
    sw += a.w;
    for (const t of a.teams) {
      counts.set(t, (counts.get(t) ?? 0) + 1);
      push(teamRes, t, err);
    }
    // Defensa: cuánto se desvió el puntaje propio de lo esperado, atribuido a los rivales
    for (const o of a.opp) push(defDelta, o, ownAct - ownPred);
  }
  const sigma = Math.sqrt(sse / Math.max(sw, 1e-9)) * sigmaScale;

  // Percentiles solo contra equipos con datos suficientes
  const eligible = teams.filter((t) => (counts.get(t) ?? 0) >= minM);
  const defOf = (t: number) => {
    const d = defDelta.get(t);
    return d && d.length >= 4 ? (mean(d) * d.length) / (d.length + 5) : null; // shrinkage
  };
  const consOf = (t: number) => {
    const e = teamRes.get(t);
    return e && e.length >= 3 ? std(e) : null;
  };
  const arr = {
    auto: eligible.map((t) => r(t, 'auto')),
    teleop: eligible.map((t) => r(t, 'teleop')),
    endgame: eligible.map((t) => r(t, 'endgame')),
    defense: eligible.map(defOf).filter((v): v is number => v !== null).map((v) => -v),
    discipline: eligible.map((t) => -r(t, 'fouls')),
    consistency: eligible.map(consOf).filter((v): v is number => v !== null).map((v) => -v),
  };

  const profiles = new Map<number, TeamProfile>();
  for (const t of teams) {
    const reliable = (counts.get(t) ?? 0) >= minM;
    const d = defOf(t);
    const cs = consOf(t);
    const p = reliable
      ? {
          auto: pctOf(r(t, 'auto'), arr.auto),
          teleop: pctOf(r(t, 'teleop'), arr.teleop),
          endgame: pctOf(r(t, 'endgame'), arr.endgame),
          defense: d === null ? null : pctOf(-d, arr.defense),
          discipline: pctOf(-r(t, 'fouls'), arr.discipline),
          consistency: cs === null ? null : pctOf(-cs, arr.consistency),
        }
      : { auto: null, teleop: null, endgame: null, defense: null, discipline: null, consistency: null };

    const labels: [string, number | null][] = [
      ['Autónomo', p.auto],
      ['Teleop', p.teleop],
      ['Endgame', p.endgame],
      ['Defensa', p.defense],
      ['Disciplina (pocas faltas)', p.discipline],
      ['Consistencia', p.consistency],
    ];
    profiles.set(t, {
      team: t,
      matches: counts.get(t) ?? 0,
      reliable,
      ratings: { auto: r(t, 'auto'), teleop: r(t, 'teleop'), endgame: r(t, 'endgame'), fouls: r(t, 'fouls') },
      total: totalOf(t),
      defense: d,
      consistency: cs,
      percentiles: p,
      strengths: labels.filter(([, v]) => v !== null && v >= 75).map(([l]) => l),
      weaknesses: labels.filter(([, v]) => v !== null && v <= 25).map(([l]) => l),
    });
  }

  return { profiles, priors, sigma, nMatches: matches.length };
}
