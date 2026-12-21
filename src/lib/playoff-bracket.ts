import { BracketsManager } from "brackets-manager";
import type { CrudInterface, Database, Id, Table } from "brackets-manager";
import type { FtcAlliance, FtcMatch } from "./ftc";

export type BracketSide = {
  participantId: Id | null;
  name: string;
  teams: number[];
  allianceNumber: number | null;
  score: number | null;
  result: "win" | "loss" | "draw" | null;
};

export type BracketMatch = {
  id: Id;
  matchNumber: number;
  series?: number;
  label: string;
  description: string;
  status: "final" | "pending";
  red: BracketSide | null;
  blue: BracketSide | null;
};

export type BracketColumn = {
  id: Id;
  number: number;
  label: string;
  matches: BracketMatch[];
};

export type BracketGroupKind = "upper" | "lower" | "final" | "other";

export type BracketGroup = {
  id: Id;
  kind: BracketGroupKind;
  title: string;
  columns: BracketColumn[];
};

export type PlayoffBracket = {
  groups: BracketGroup[];
  allianceCount: number;
  matchCount: number;
};

const GROUP_ORDER: BracketGroupKind[] = ["upper", "lower", "final", "other"];

const GROUP_TITLES: Record<BracketGroupKind, string> = {
  upper: "Upper Bracket",
  lower: "Lower Bracket",
  final: "Final",
  other: "Playoffs",
};

const STATUS_COMPLETED = 4;

type SideInfo = {
  key: string;
  name: string;
  teams: number[];
  allianceNumber: number | null;
};

type ParsedLocation = {
  kind: BracketGroupKind;
  round: number | null;
  matchNo: number | null;
};

type ParticipantMeta = SideInfo & { id: number };

/**
 * Minimal in-memory implementation of brackets-manager's storage contract.
 * The event pages are pre-rendered, so the bracket is built and queried at render time.
 */
function createMemoryStorage(): CrudInterface {
  const tables: Record<Table, any[]> = {
    participant: [],
    stage: [],
    group: [],
    round: [],
    match: [],
    match_game: [],
  };

  const nextId = (table: Table) =>
    tables[table].reduce(
      (max, row) => Math.max(max, typeof row.id === "number" ? row.id : -1),
      -1,
    ) + 1;

  const storage = {
    async insert(table: Table, value: any) {
      if (Array.isArray(value)) {
        for (const item of value) {
          const id = typeof item?.id === "number" ? item.id : nextId(table);
          tables[table].push({ ...item, id });
        }
        return true;
      }
      const id = typeof value?.id === "number" ? value.id : nextId(table);
      tables[table].push({ ...value, id });
      return id;
    },

    async select(table: Table, filter?: any) {
      if (filter === undefined) return tables[table].map((row) => ({ ...row }));
      if (typeof filter === "number" || typeof filter === "string") {
        const found = tables[table].find((row) => row.id === filter);
        return found ? { ...found } : null;
      }
      return tables[table]
        .filter((row) => Object.entries(filter).every(([key, val]) => row[key] === val))
        .map((row) => ({ ...row }));
    },

    async update(table: Table, filterOrId: any, valueOrId?: any, maybeValue?: any) {
      if (typeof filterOrId === "number" || typeof filterOrId === "string") {
        const row = tables[table].find((item) => item.id === filterOrId);
        if (row && valueOrId) Object.assign(row, valueOrId);
        return true;
      }
      const patch = maybeValue ?? valueOrId ?? {};
      for (const row of tables[table]) {
        if (Object.entries(filterOrId ?? {}).every(([key, val]) => row[key] === val)) {
          Object.assign(row, patch);
        }
      }
      return true;
    },

    async delete(table: Table, filter?: any) {
      if (filter === undefined) {
        tables[table] = [];
        return true;
      }
      if (typeof filter === "number" || typeof filter === "string") {
        tables[table] = tables[table].filter((row) => row.id !== filter);
        return true;
      }
      tables[table] = tables[table].filter(
        (row) => !Object.entries(filter).every(([key, val]) => row[key] === val),
      );
      return true;
    },
  };

  return storage as unknown as CrudInterface;
}

function teamsForColor(match: FtcMatch, color: "Red" | "Blue"): number[] {
  return (match.teams || [])
    .filter((t) => (t.station || "").startsWith(color))
    .map((t) => t.teamNumber)
    .filter((n) => typeof n === "number" && Number.isFinite(n));
}

function buildAllianceMembers(alliances: FtcAlliance[]): Map<number, number[]> {
  const out = new Map<number, number[]>();
  for (const alliance of alliances) {
    const set = new Set<number>();
    for (const slot of [
      alliance.captain,
      alliance.round1,
      alliance.round2,
      alliance.round3,
      alliance.backup,
    ]) {
      if (slot && typeof slot.teamNumber === "number") set.add(slot.teamNumber);
    }
    if (typeof alliance.number === "number") out.set(alliance.number, [...set]);
  }
  return out;
}

function findBestAlliance(teams: number[], members: Map<number, number[]>): number | null {
  let best: { number: number; overlap: number; diff: number } | null = null;
  for (const [number, list] of members) {
    const overlap = list.filter((team) => teams.includes(team)).length;
    if (overlap === 0) continue;
    const diff = Math.abs(list.length - teams.length);
    if (
      !best ||
      overlap > best.overlap ||
      (overlap === best.overlap && diff < best.diff)
    ) {
      best = { number, overlap, diff };
    }
  }
  return best?.number ?? null;
}

function describeSide(
  match: FtcMatch,
  color: "Red" | "Blue",
  members: Map<number, number[]>,
): SideInfo | null {
  const teams = teamsForColor(match, color);
  if (teams.length === 0) return null;

  const allianceNumber = findBestAlliance(teams, members);
  if (allianceNumber != null) {
    return {
      key: `alliance:${allianceNumber}`,
      name: `Alliance ${allianceNumber}`,
      teams,
      allianceNumber,
    };
  }

  return {
    key: `teams:${teams.slice().sort((a, b) => a - b).join("-")}`,
    name: teams.map((n) => `#${n}`).join(" · "),
    teams,
    allianceNumber: null,
  };
}

function parseLocation(description: string | undefined): ParsedLocation {
  const raw = (description || "").replace(/\s+/g, " ").trim();
  const lower = raw.toLowerCase();

  let kind: BracketGroupKind = "other";
  if (lower.includes("upper") || lower.includes("winner")) kind = "upper";
  else if (lower.includes("lower") || lower.includes("loser")) kind = "lower";
  else if (lower.includes("final")) kind = "final";

  const round = raw.match(/round\s*(\d+)/i);
  const matchNo = raw.match(/match\s*(\d+)/i);

  return {
    kind,
    round: round ? Number(round[1]) : null,
    matchNo: matchNo ? Number(matchNo[1]) : null,
  };
}

function comparePlayoffMatches(a: FtcMatch, b: FtcMatch): number {
  const seriesDiff = (a.series ?? 0) - (b.series ?? 0);
  if (seriesDiff !== 0) return seriesDiff;
  return (a.matchNumber ?? 0) - (b.matchNumber ?? 0);
}

/**
 * Builds a normalized playoff bracket using brackets-manager.
 *
 * FTC publishes playoff matches as a flat list (upper/lower/final rounds), so we
 * translate them into a brackets-manager database, import it and query the stage
 * data back through the manager before handing a view model to the UI.
 */
export async function buildPlayoffBracket(
  alliances: FtcAlliance[],
  playoffMatches: FtcMatch[],
): Promise<PlayoffBracket | null> {
  const matches = playoffMatches
    .filter((m) => /playoff/i.test(m.tournamentLevel || ""))
    .slice()
    .sort(comparePlayoffMatches);

  if (matches.length === 0) return null;

  const members = buildAllianceMembers(alliances);

  type ParsedMatch = {
    ftc: FtcMatch;
    location: ParsedLocation;
    roundKey: string;
  };

  const parsed: ParsedMatch[] = matches.map((ftc) => {
    const location = parseLocation(ftc.description);
    const roundKey =
      location.kind === "final" || location.kind === "other"
        ? "all"
        : location.round != null
          ? String(location.round)
          : "all";
    return { ftc, location, roundKey };
  });

  // kind -> roundKey -> matches
  const columnsByKind = new Map<
    BracketGroupKind,
    Map<string, { round: number | null; matches: FtcMatch[] }>
  >();

  for (const { ftc, location, roundKey } of parsed) {
    if (!columnsByKind.has(location.kind)) columnsByKind.set(location.kind, new Map());
    const kindMap = columnsByKind.get(location.kind)!;
    if (!kindMap.has(roundKey)) {
      kindMap.set(roundKey, {
        round: location.kind === "final" || location.kind === "other" ? null : location.round,
        matches: [],
      });
    }
    kindMap.get(roundKey)!.matches.push(ftc);
  }

  const participants: Database["participant"] = [];
  const participantMeta = new Map<number, ParticipantMeta>();

  const getParticipant = (info: SideInfo): ParticipantMeta => {
    for (const meta of participantMeta.values()) {
      if (meta.key === info.key) return meta;
    }
    const meta: ParticipantMeta = { ...info, id: participants.length };
    participants.push({ id: meta.id, tournament_id: 0, name: meta.name });
    participantMeta.set(meta.id, meta);
    return meta;
  };

  const groups: Database["group"] = [];
  const rounds: Database["round"] = [];
  const matchesDb: Database["match"] = [];
  const matchMeta = new Map<
    number,
    { ftc: FtcMatch; matchNumber: number; description: string }
  >();
  const groupMeta = new Map<number, { kind: BracketGroupKind; title: string }>();
  const roundMeta = new Map<number, { label: string }>();

  const kindsPresent = GROUP_ORDER.filter((kind) => columnsByKind.has(kind));
  let roundId = 0;
  let matchId = 0;

  kindsPresent.forEach((kind, groupIndex) => {
    const groupId = groupIndex;
    groups.push({ id: groupId, stage_id: 0, number: groupIndex + 1 });
    groupMeta.set(groupId, { kind, title: GROUP_TITLES[kind] });

    const kindMap = columnsByKind.get(kind)!;
    const columns = [...kindMap.entries()].sort((a, b) => {
      if (a[1].round == null && b[1].round == null) return 0;
      if (a[1].round == null) return 1;
      if (b[1].round == null) return -1;
      return a[1].round - b[1].round;
    });

    columns.forEach(([, column], roundIndex) => {
      const id = roundId++;
      rounds.push({ id, stage_id: 0, group_id: groupId, number: roundIndex + 1 });
      roundMeta.set(id, {
        label:
          kind === "final"
            ? "Final"
            : kind === "other" || column.round == null
              ? "Matches"
              : `Round ${column.round}`,
      });

      column.matches.sort(comparePlayoffMatches).forEach((ftc, matchIndex) => {
        const redInfo = describeSide(ftc, "Red", members);
        const blueInfo = describeSide(ftc, "Blue", members);
        const red = redInfo ? getParticipant(redInfo) : null;
        const blue = blueInfo ? getParticipant(blueInfo) : null;

        const redScore = ftc.scoreRedFinal ?? null;
        const blueScore = ftc.scoreBlueFinal ?? null;
        const hasScores = redScore != null && blueScore != null;

        let redResult: "win" | "loss" | "draw" | undefined;
        let blueResult: "win" | "loss" | "draw" | undefined;
        if (hasScores) {
          if (redScore > blueScore) {
            redResult = "win";
            blueResult = "loss";
          } else if (blueScore > redScore) {
            redResult = "loss";
            blueResult = "win";
          } else {
            redResult = "draw";
            blueResult = "draw";
          }
        }

        const opponent = (
          participant: ParticipantMeta | null,
          score: number | null,
          result: "win" | "loss" | "draw" | undefined,
        ) =>
          participant || score != null
            ? {
                id: participant?.id ?? null,
                ...(score != null ? { score } : {}),
                ...(result ? { result } : {}),
              }
            : null;

        const location = parseLocation(ftc.description);
        const matchNumber =
          location.matchNo ?? ftc.matchNumber ?? ftc.series ?? matchIndex + 1;

        matchesDb.push({
          id: matchId,
          stage_id: 0,
          group_id: groupId,
          round_id: id,
          number: matchIndex + 1,
          child_count: 0,
          status: (hasScores
            ? STATUS_COMPLETED
            : red && blue
              ? 2
              : red || blue
                ? 1
                : 0) as Database["match"][number]["status"],
          opponent1: opponent(red, redScore, redResult) as any,
          opponent2: opponent(blue, blueScore, blueResult) as any,
        });
        matchMeta.set(matchId, {
          ftc,
          matchNumber,
          description: (ftc.description || "").replace(/\s+/g, " ").trim(),
        });
        matchId++;
      });
    });
  });

  const finalMatches = matches.filter((m) => parseLocation(m.description).kind === "final");

  const database: Database = {
    participant: participants,
    stage: [
      {
        id: 0,
        tournament_id: 0,
        name: "Playoff Bracket",
        type: "double_elimination",
        settings: { grandFinal: finalMatches.length > 1 ? "double" : "simple" },
        number: 1,
      },
    ],
    group: groups,
    round: rounds,
    match: matchesDb,
    match_game: [],
  };

  const manager = new BracketsManager(createMemoryStorage());
  await manager.import(database, false);
  const stageData = await manager.get.stageData(0);

  const participantById = new Map(stageData.participant.map((p) => [p.id, p]));

  const toSide = (
    opponent: (typeof stageData.match)[number]["opponent1"],
  ): BracketSide | null => {
    if (!opponent) return null;
    const id = opponent.id ?? null;
    const participant = id != null ? participantById.get(id) : null;
    const meta = id != null ? participantMeta.get(Number(id)) : null;
    if (!participant && !meta && opponent.score == null) return null;

    return {
      participantId: id,
      name: meta?.name ?? participant?.name ?? "Por definir",
      teams: meta?.teams ?? [],
      allianceNumber: meta?.allianceNumber ?? null,
      score: typeof opponent.score === "number" ? opponent.score : null,
      result: opponent.result ?? null,
    };
  };

  const viewGroups: BracketGroup[] = stageData.group
    .slice()
    .sort((a, b) => a.number - b.number)
    .map((group) => {
      const meta = groupMeta.get(Number(group.id)) ?? {
        kind: "other" as const,
        title: GROUP_TITLES.other,
      };
      const columns: BracketColumn[] = stageData.round
        .filter((round) => round.group_id === group.id)
        .sort((a, b) => a.number - b.number)
        .map((round) => {
          const roundMatches: BracketMatch[] = stageData.match
            .filter((match) => match.round_id === round.id)
            .sort((a, b) => a.number - b.number)
            .map((match) => {
              const info = matchMeta.get(Number(match.id));
              const red = toSide(match.opponent1);
              const blue = toSide(match.opponent2);
              const isFinal =
                match.status === STATUS_COMPLETED ||
                (red?.score != null && blue?.score != null);
              const matchNumber = info?.matchNumber ?? match.number;

              return {
                id: match.id,
                matchNumber,
                series: info?.ftc.series,
                label: `Match ${matchNumber}`,
                description: info?.description ?? "",
                status: isFinal ? "final" : "pending",
                red,
                blue,
              };
            });

          return {
            id: round.id,
            number: round.number,
            label: roundMeta.get(Number(round.id))?.label ?? `Round ${round.number}`,
            matches: roundMatches,
          };
        });

      return {
        id: group.id,
        kind: meta.kind,
        title: meta.title,
        columns,
      };
    })
    .filter((group) => group.columns.some((column) => column.matches.length > 0));

  return {
    groups: viewGroups,
    allianceCount: alliances.length,
    matchCount: matches.length,
  };
}
