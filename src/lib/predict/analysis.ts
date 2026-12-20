// src/lib/predict/analysis.ts
// Convierte los números del modelo en una explicación: por qué gana cada alianza y dónde está el riesgo.
import type {
    AllianceAnalysis,
    AlliancePrediction,
    Component,
    Insight,
    MatchAnalysis,
    Model,
    PhaseFactor,
    TeamProfile,
  } from './types';
  
  const Z80 = 1.2816;
  const PHASES: Component[] = ['auto', 'teleop', 'endgame', 'fouls'];
  const LABEL: Record<Component, string> = {
    auto: 'Autónomo',
    teleop: 'Teleop',
    endgame: 'Endgame',
    fouls: 'Faltas del rival',
  };
  const SIDE = { red: 'Red', blue: 'Blue' } as const;
  type Side = 'red' | 'blue';
  
  const f0 = (n: number) => n.toFixed(0);
  const f1 = (n: number) => n.toFixed(1);
  const lower = (s: string) => s.toLowerCase();
  const phaseVal = (a: AlliancePrediction, k: Component) => (k === 'fouls' ? a.breakdown.foulsFromOpponent : a.breakdown[k]);
  const own = (a: AlliancePrediction) => a.breakdown.auto + a.breakdown.teleop + a.breakdown.endgame; // sin faltas
  
  export function explainMatch(p: {
    red: AlliancePrediction;
    blue: AlliancePrediction;
    margin: number;
    pRed: number;
    sigmaMargin: number;
    profiles: Record<number, TeamProfile>;
  }): MatchAnalysis {
    const { red, blue, margin, pRed, sigmaMargin, profiles } = p;
    const winner: Side = pRed >= 0.5 ? 'red' : 'blue';
    const loser: Side = winner === 'red' ? 'blue' : 'red';
    const pWin = Math.max(pRed, 1 - pRed);
    const closeness: MatchAnalysis['closeness'] = pWin < 0.58 ? 'parejo' : pWin < 0.75 ? 'ventaja moderada' : 'ventaja clara';
    const pct = Math.round(pWin * 100);
  
    // La suma de los diffs de cada fase es exactamente el margen esperado.
    const factors: PhaseFactor[] = PHASES.map((k) => {
      const r = phaseVal(red, k);
      const b = phaseVal(blue, k);
      const diff = r - b;
      return { key: k, label: LABEL[k], red: r, blue: b, diff, favors: (Math.abs(diff) < 1 ? 'even' : diff > 0 ? 'red' : 'blue') as PhaseFactor['favors'] };
    })
      .filter((f) => f.red > 0.05 || f.blue > 0.05)
      .sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff));
  
    const headline =
      closeness === 'parejo'
        ? `Match muy parejo: ${SIDE[winner]} tiene una ligera ventaja (${pct}%)`
        : `${SIDE[winner]} es favorita (${pct}%) y ganaría por ~${f0(Math.abs(margin))} pts`;
  
    const sign = winner === 'red' ? 1 : -1;
    const pro = factors.filter((f) => f.diff * sign >= 1);
    const con = factors.filter((f) => f.diff * sign <= -1);
    const why: string[] = [];
    if (pro.length) {
      why.push(
        `${SIDE[winner]} se impone sobre todo en ${pro.slice(0, 2).map((f) => `${lower(f.label)} (+${f1(Math.abs(f.diff))})`).join(' y ')}.`,
      );
    } else {
      why.push('Ninguna fase da una ventaja clara; el resultado depende de pequeños detalles.');
    }
    if (con.length) {
      why.push(
        `${SIDE[loser]} compensa en ${lower(con[0].label)} (+${f1(Math.abs(con[0].diff))}), pero ${closeness === 'parejo' ? 'podría bastar para voltearlo' : 'no alcanza'}.`,
      );
    }
  
    const insights: Insight[] = [];
    const tag = (side: Side, rows: AlliancePrediction['perTeam']) => rows.map((t) => ({ ...t, side }));
    const all = [...tag('red', red.perTeam), ...tag('blue', blue.perTeam)];
    const avg = all.reduce((s, t) => s + t.total, 0) / all.length;
  
    // Robot estrella
    const star = [...all].sort((a, b) => b.total - a.total)[0];
    if (star && star.total - avg >= 2) {
      insights.push({
        tone: star.side,
        text: `#${star.team} (${SIDE[star.side]}) es el robot que más puntos aporta: ${f1(star.total)} pts, ${f1(star.total - avg)} sobre el promedio de este match.`,
      });
    }
  
    // Eslabón más débil
    const weakest = (rows: AlliancePrediction['perTeam']) => [...rows].sort((a, b) => a.total - b.total)[0];
    const wr = weakest(red.perTeam);
    const wb = weakest(blue.perTeam);
    if (Math.abs(wr.total - wb.total) >= 3) {
      const [low, lowSide, high, highSide] = wr.total < wb.total ? [wr, 'red', wb, 'blue'] : [wb, 'blue', wr, 'red'];
      insights.push({
        tone: highSide as Side,
        text: `El socio más débil de ${SIDE[lowSide as Side]} (#${low.team}, ${f1(low.total)} pts) aporta menos que el de ${SIDE[highSide as Side]} (#${high.team}, ${f1(high.total)} pts).`,
      });
    }
  
    // Dependencia de un solo robot
    for (const [side, a] of [['red', red], ['blue', blue]] as const) {
      const tot = a.perTeam.reduce((s, t) => s + t.total, 0);
      const top = [...a.perTeam].sort((x, y) => y.total - x.total)[0];
      if (tot > 0 && top.total / tot > 0.65) {
        insights.push({
          tone: 'warn',
          text: `${SIDE[side]} depende mucho de #${top.team} (${f0((100 * top.total) / tot)}% de sus puntos): si tiene un mal match, la alianza se cae.`,
        });
      }
    }
  
    // Consistencia
    const cons = (a: AlliancePrediction) => {
      const c = a.perTeam.map((t) => profiles[t.team]?.consistency).filter((v): v is number => v != null);
      return c.length === 2 ? (c[0] + c[1]) / 2 : null;
    };
    const cr = cons(red);
    const cb = cons(blue);
    if (cr != null && cb != null && Math.max(cr, cb) / Math.max(Math.min(cr, cb), 1e-6) >= 1.2) {
      const steady: Side = cr < cb ? 'red' : 'blue';
      insights.push({
        tone: steady,
        text: `${SIDE[steady]} es más consistente (±${f0(Math.min(cr, cb))} vs ±${f0(Math.max(cr, cb))} pts por match): menos riesgo de un mal día.`,
      });
    }
  
    // Defensa (contexto; NO está incluida en el marcador estimado)
    const def = (a: AlliancePrediction) => {
      const d = a.perTeam.map((t) => profiles[t.team]?.defense).filter((v): v is number => v != null);
      return d.length ? d.reduce((s, v) => s - v, 0) : null; // positivo = reduce puntos del rival
    };
    const dr = def(red);
    const db = def(blue);
    if (dr != null && db != null && Math.abs(dr - db) >= 3) {
      const better: Side = dr > db ? 'red' : 'blue';
      insights.push({
        tone: better,
        text: `${SIDE[better]} tiene mejor perfil defensivo: sus rivales suelen quedar ~${f0(Math.abs(dr - db))} pts por debajo de lo esperado. (Contexto: no está sumado al marcador estimado.)`,
      });
    }
  
    // Calidad de datos
    const low = all.filter((t) => !profiles[t.team]?.reliable).map((t) => `#${t.team}`);
    if (low.length) {
      insights.push({ tone: 'warn', text: `Pocos datos de ${low.join(', ')}: esta predicción es menos fiable.` });
    }
  
    return {
      headline,
      why,
      closeness,
      upsetChance: 1 - pWin,
      margin: { value: margin, low: margin - Z80 * sigmaMargin, high: margin + Z80 * sigmaMargin },
      factors,
      insights,
    };
  }
  
  export function explainAlliance(a: AlliancePrediction, model: Model, profiles: Record<number, TeamProfile>): AllianceAnalysis {
    const comp = PHASES.map((k) => {
      const points = phaseVal(a, k);
      const average = 2 * model.priors[k];
      return { key: k, label: LABEL[k], points, share: a.total > 0 ? points / a.total : 0, average, vsAverage: points - average };
    }).filter((c) => c.points > 0.05 || c.average > 0.05);
  
    const phases = comp.filter((c) => c.key !== 'fouls');
    const ownAvg = phases.reduce((s, c) => s + c.average, 0);
    const diffTotal = own(a) - ownAvg;
    const headline =
      diffTotal >= 3
        ? `Alianza por encima del promedio: +${f1(diffTotal)} pts`
        : diffTotal <= -3
          ? `Alianza por debajo del promedio: ${f1(diffTotal)} pts`
          : 'Alianza en línea con el promedio';
  
    const insights: Insight[] = [];
    const top = [...comp].sort((x, y) => y.share - x.share)[0];
    if (top) insights.push({ tone: 'neutral', text: `Su mayor fuente de puntos es ${lower(top.label)} (${f0(top.share * 100)}% del total).` });
  
    const byGap = [...phases].sort((x, y) => y.vsAverage - x.vsAverage);
    const best = byGap[0];
    const worst = byGap[byGap.length - 1];
    if (best && best.vsAverage >= 2) insights.push({ tone: 'good', text: `Sobresale en ${lower(best.label)}: ${f1(best.points)} pts, ${f1(best.vsAverage)} más que una alianza promedio.` });
    if (worst && worst !== best && worst.vsAverage <= -2) insights.push({ tone: 'bad', text: `Punto débil: ${lower(worst.label)} (${f1(Math.abs(worst.vsAverage))} pts bajo el promedio).` });
  
    const tot = a.perTeam.reduce((s, t) => s + t.total, 0);
    const star = [...a.perTeam].sort((x, y) => y.total - x.total)[0];
    if (tot > 0 && star.total / tot > 0.65) {
      insights.push({ tone: 'warn', text: `Depende mucho de #${star.team} (${f0((100 * star.total) / tot)}% de los puntos propios).` });
    } else if (a.perTeam.length === 2) {
      insights.push({ tone: 'good', text: 'Aporte equilibrado entre los dos equipos.' });
    }
  
    const low = a.teams.filter((t) => !profiles[t]?.reliable).map((t) => `#${t}`);
    if (low.length) insights.push({ tone: 'warn', text: `Pocos datos de ${low.join(', ')}: la estimación es menos fiable.` });
  
    return { headline, composition: comp, insights };
  }