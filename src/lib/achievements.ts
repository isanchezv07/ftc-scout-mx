import type { TeamProfile, FtcAward, FtcEvent } from "./ftc";

export type BadgeTone = "gold" | "violet" | "blue";
export type BadgeIcon = "crown" | "star" | "globe";

export type TeamBadge = {
  id: string;
  label: string;
  description: string;
  tone: BadgeTone;
  icon: BadgeIcon;
  count: number;
  highlights: string[];
};

function normalize(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

function isFirstPlace(award: FtcAward): boolean {
  if (typeof award.series === "number") return award.series === 1;
  return !/\b(2nd|3rd|second|third)\s+place\b/i.test(award.name || "");
}

function isWinningAlliance(award: FtcAward): boolean {
  return /winning alliance/i.test(award.name || "") && isFirstPlace(award);
}

function isInspireAward(award: FtcAward): boolean {
  return /^inspire award\b/i.test(award.name || "") && isFirstPlace(award);
}

/** National-level Mexican events: Mexico Championship (MXCMP*) and Mexico Premier Event (FPEMX). */
export function isNationalEvent(event: FtcEvent): boolean {
  const code = (event.code || "").toUpperCase();
  const name = normalize(event.name || "");
  if (/^MXCMP/.test(code) || /^FPE/.test(code)) return true;
  return /campeonato nacional/i.test(name) && !/new mexico/i.test(name);
}

/** FIRST Championship (World Championship); division and main events share a season. */
export function isWorldChampionshipEvent(event: FtcEvent): boolean {
  const code = (event.code || "").toUpperCase();
  const type = (event.typeName || "").toLowerCase();
  const name = (event.name || "").toLowerCase();
  return code.startsWith("FTCCMP") || type.includes("first championship") || name.includes("world championship");
}

/** Three high-signal achievement badges derived from the team's FTC history. */
export function computeTeamBadges(profile: TeamProfile): TeamBadge[] {
  const nationalWins = new Map<string, string>();
  const inspireWins = new Map<string, string>();
  const worldSeasons = new Set<string>();

  for (const entry of profile.events) {
    const { event, season, awards } = entry;
    const eventKey = `${season}|${event.code}`;
    const eventLabel = `${event.name.trim()} (${season})`;

    if (isWorldChampionshipEvent(event)) worldSeasons.add(season);

    for (const award of awards) {
      const champion = isWinningAlliance(award) || isInspireAward(award);
      if (isNationalEvent(event) && champion && !nationalWins.has(eventKey)) {
        nationalWins.set(eventKey, `${eventLabel} · ${award.name}`);
      }
      if (isInspireAward(award)) inspireWins.set(eventKey, eventLabel);
    }
  }

  const badges: TeamBadge[] = [];

  if (nationalWins.size > 0) {
    const highlights = [...nationalWins.values()].slice(0, 4);
    badges.push({
      id: "national-champion",
      label: "Campeón Nacional",
      tone: "gold",
      icon: "crown",
      count: nationalWins.size,
      highlights,
      description: `Campeón Nacional: ${highlights.join(" · ")}`,
    });
  }

  if (inspireWins.size > 0) {
    const highlights = [...inspireWins.values()].slice(0, 4);
    badges.push({
      id: "inspire-award",
      label: "Inspire Award",
      tone: "violet",
      icon: "star",
      count: inspireWins.size,
      highlights,
      description: `Inspire Award: ${highlights.join(" · ")}`,
    });
  }

  if (worldSeasons.size > 0) {
    const seasons = [...worldSeasons].sort();
    const times = seasons.length;
    badges.push({
      id: "worlds",
      label: "Mundial",
      tone: "blue",
      icon: "globe",
      count: times,
      highlights: [`Temporadas: ${seasons.join(", ")}`],
      description: `Asistió al FIRST Championship (Mundial) ${times} ${times === 1 ? "vez" : "veces"}: temporadas ${seasons.join(", ")}`,
    });
  }

  return badges;
}

export const BADGE_ICON_CLASSES: Record<BadgeTone, string> = {
  gold: "text-amber-400/70",
  violet: "text-violet-400/70",
  blue: "text-blue-400/70",
};
