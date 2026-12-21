import type { APIRoute } from "astro";
import { getSeason, hasFtcCredentials, searchTeams, teamDisplayName } from "../../lib/ftc";

export const prerender = false;

export const GET: APIRoute = async ({ url }) => {
  if (!hasFtcCredentials()) {
    return json({ error: "Faltan credenciales de la FTC API." }, 500);
  }

  const season = url.searchParams.get("season") || getSeason();
  const q = (url.searchParams.get("q") || "").trim();

  if (q.length < 1) {
    return json({ season, results: [] });
  }

  try {
    const results = await searchTeams(q, season, 8);
    return json({
      season,
      query: q,
      results: results.map((t) => ({
        teamNumber: t.teamNumber,
        name: teamDisplayName(t),
        nameFull: t.nameFull || null,
        school: t.schoolName || null,
        city: t.city || null,
        state: t.stateProv || null,
        country: t.country || null,
        rookieYear: t.rookieYear || null,
      })),
    });
  } catch (err) {
    console.error("[api/team-search]", err);
    return json({ error: "No se pudo buscar equipos." }, 500);
  }
};

function json(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}
