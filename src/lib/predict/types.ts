// src/lib/predictor/types.ts

export const COMPONENTS = ['auto', 'teleop', 'endgame', 'fouls'] as const;
export type Component = (typeof COMPONENTS)[number];

/** Puntos de UNA alianza en UN match, separados por componente.
 *  fouls = puntos de penalización que ESA alianza COMETIÓ (se los lleva el rival). */
export type Comps = Record<Component, number>;
export type Pair = [number, number];

export interface AllianceData {
  teams: Pair;
  comps: Comps;
}

export interface MatchRecord {
  key: string;
  eventCode: string;
  date: number; // ms epoch
  weight: number; // 1 normal, >1 para el evento actual
  red: AllianceData;
  blue: AllianceData;
  redFinal: number;
  blueFinal: number;
  hasBreakdown?: boolean; // false si /scores no trajo desglose (se usó solo el marcador oficial)
}

export interface TeamProfile {
  team: number;
  matches: number; // matches usados para estimarlo
  reliable: boolean; // false si tiene pocos datos
  ratings: Comps; // puntos que aporta por componente (fouls = puntos que regala)
  total: number; // auto + teleop + endgame
  defense: number | null; // negativo = reduce el puntaje rival (mejor defensa)
  consistency: number | null; // desviación estándar (menor = más consistente)
  percentiles: {
    auto: number | null;
    teleop: number | null;
    endgame: number | null;
    defense: number | null;
    discipline: number | null;
    consistency: number | null;
  };
  strengths: string[];
  weaknesses: string[];
}

export interface Model {
  profiles: Map<number, TeamProfile>;
  priors: Comps; // aporte promedio por equipo (para equipos sin datos)
  sigma: number; // error típico del puntaje de una alianza
  nMatches: number;
}

export interface TeamContribution {
  team: number;
  auto: number;
  teleop: number;
  endgame: number;
  total: number;
}

export interface AlliancePrediction {
  teams: Pair;
  breakdown: { auto: number; teleop: number; endgame: number; foulsFromOpponent: number };
  total: number;
  range: { low: number; high: number }; // intervalo ~80%: el score real caerá ahí 8 de cada 10 veces
  perTeam: TeamContribution[]; // cuánto aporta cada equipo
}

type ComponentKey = 'auto' | 'teleop' | 'endgame' | 'fouls';
export interface Edge {
  diff: number; // rojo - azul
  leader: 'red' | 'blue' | 'even';
}

export type Tone = 'red' | 'blue' | 'good' | 'bad' | 'neutral' | 'warn';
export interface Insight {
  tone: Tone;
  text: string;
}

/** Una fase del match (auto/teleop/endgame/faltas) comparada entre las dos alianzas. La suma de diffs = margen. */
export interface PhaseFactor {
  key: Component;
  label: string;
  red: number;
  blue: number;
  diff: number; // rojo - azul
  favors: 'red' | 'blue' | 'even';
}

export interface MatchAnalysis {
  headline: string;
  why: string[]; // explicación corta de por qué gana el favorito
  closeness: 'parejo' | 'ventaja moderada' | 'ventaja clara';
  upsetChance: number; // probabilidad de que gane el no favorito (0-1)
  margin: { value: number; low: number; high: number }; // margen esperado e intervalo ~80%
  factors: PhaseFactor[]; // ordenados por impacto
  insights: Insight[];
}

export interface CompositionItem {
  key: Component;
  label: string;
  points: number;
  share: number; // fracción del total
  average: number; // lo que haría una alianza promedio en esa fase
  vsAverage: number;
}

export interface AllianceAnalysis {
  headline: string;
  composition: CompositionItem[];
  insights: Insight[];
}

/** MODO 1: 2 equipos -> cuánto puntaje puede hacer esa alianza (contra un rival promedio). */
export interface AllianceForecast extends AlliancePrediction {
  analysis: AllianceAnalysis;
  confidence: 'alta' | 'media' | 'baja';
  warnings: string[];
  profiles: Record<number, TeamProfile>;
}

/** MODO 2: 4 equipos -> quién gana y por cuánto. */
export interface Prediction {
  red: AlliancePrediction;
  blue: AlliancePrediction;
  margin: number; // red - blue
  pRed: number;
  pBlue: number;
  winner: 'red' | 'blue' | 'toss-up';
  confidence: 'alta' | 'media' | 'baja';
  edges: Record<ComponentKey, Edge>; // quién domina cada componente
  analysis: MatchAnalysis; // por qué gana el favorito, con factores e insights
  warnings: string[];
  profiles: Record<number, TeamProfile>;
}