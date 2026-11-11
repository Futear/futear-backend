import Player from "../../../models/Player.js";
import Coach from "../../../models/Coach.js";
import Club from "../../../models/Club.js";
import Competition from "../../../models/Competition.js";
import NationalTeam from "../../../models/NationalTeam.js";

import {
  weightedShuffle,
  shuffle,
  getConmebolClubMinProbability,
} from "./helpers.js";

// =========================================================
// Helpers de selección
// =========================================================

// Potencia mayor para favorecer clubes más populares sin
// eliminar por completo las posibilidades de otros clubes.
function getClubSelectionWeight(club) {
  return Math.pow(Math.max(0, Number(club.probability) || 0), 2);
}

function getLeagueSelectionWeight(league) {
  return Math.pow(Math.max(0, Number(league.probability) || 0), 1.5);
}

function selectClubsByLeague(candidatesByLeague, targetClubs = 11) {
  const selectedClubs = [];
  const selectedIds = new Set();

  const MAX_CLUBS_PER_LEAGUE = 2;

  // Primera pasada: priorizar clubes populares y mantener variedad.
  for (let round = 0; round < MAX_CLUBS_PER_LEAGUE; round++) {
    for (const group of candidatesByLeague) {
      if (selectedClubs.length >= targetClubs) break;

      const club = group.clubs[round];

      if (!club) continue;

      const id = String(club._id);

      if (selectedIds.has(id)) continue;

      selectedIds.add(id);
      selectedClubs.push({
        club,
        league: group.league,
      });
    }

    if (selectedClubs.length >= targetClubs) break;
  }

  // Segunda pasada: si faltan clubes, completar dando prioridad
  // a los más populares en lugar de usar un shuffle uniforme.
  if (selectedClubs.length < targetClubs) {
    const remaining = [];

    for (const group of candidatesByLeague) {
      for (const club of group.clubs) {
        if (selectedIds.has(String(club._id))) continue;

        remaining.push({
          club,
          league: group.league,
        });
      }
    }

    const orderedRemaining = weightedShuffle(remaining, (candidate) =>
      getClubSelectionWeight(candidate.club),
    );

    for (const candidate of orderedRemaining) {
      if (selectedClubs.length >= targetClubs) break;

      const id = String(candidate.club._id);

      if (selectedIds.has(id)) continue;

      selectedIds.add(id);
      selectedClubs.push(candidate);
    }
  }

  return shuffle(selectedClubs);
}

function createEmptyContent({ context, scopeId, gameType, suffix = "empty" }) {
  const generatedAt = Date.now();

  return {
    type: "generated",
    gameType,
    context,
    scopeId: scopeId || null,
    generatedAt,
    seed: `${context}-${scopeId || "global"}-${gameType}-${suffix}-${generatedAt}`,
    payload: {
      entries: [],
    },
  };
}

function mapClubPlayer(player) {
  return {
    _id: player._id,
    type: "player",
    fullName: player.fullName,
    shortName: player.shortName,
    profileImage: player.profileImage,
    positions: player.positions || [],
    popularity: player.popularity || 0,
    currentClub: player.currentClub,
  };
}

function mapCoach(coach) {
  return {
    _id: coach._id,
    type: "coach",
    fullName: coach.fullName,
    shortName: coach.shortName,
    profileImage: coach.profileImage,
    currentTeam: coach.currentTeam,
  };
}

/* =========================================================
   INSTRUMENTACION LIGERA
   Una linea por corrida del generador (nunca por jugador ni
   por consulta): duracion total, ligas evaluadas y tiempo por
   fase. Sin datos de contenido ni de usuarios.
   ========================================================= */

function createRunTimings() {
  return {
    leaguesEvaluated: 0,
    leaguesWithCandidates: 0,
    clubsSelected: 0,
    clubsSelectionMs: 0,
    playersMs: 0,
    coachesMs: 0,
  };
}

function logTeamRun(gameType, timings, totalDurationMs, outcome = "generated") {
  console.log("[TeamGenerator]", {
    gameType,
    outcome,
    leaguesEvaluated: timings.leaguesEvaluated,
    leaguesWithCandidates: timings.leaguesWithCandidates,
    clubsSelected: timings.clubsSelected,
    clubsSelectionMs: timings.clubsSelectionMs,
    playersMs: timings.playersMs,
    coachesMs: timings.coachesMs,
    totalDurationMs,
  });
}

/* Proyeccion IDENTICA a la que ya usaba el aggregate de clubes
   (el Club.find previo no proyectaba, pero su resultado solo se
   usaba para construir los ids del aggregate). */
const CLUB_AGGREGATE_PROJECTION = {
  _id: 1,
  name: 1,
  shortName: 1,
  slug: 1,
  logoUrl: 1,
  country: 1,
  probability: 1,
  leagueId: 1,
};

async function appendCoachEntry(entries, timings) {
  if (!entries.length) return;

  const clubEntries = entries.filter((entry) => entry.type === "club");

  if (!clubEntries.length) return;

  // Intentar primero con los clubes seleccionados más populares.
  const orderedEntries = weightedShuffle(clubEntries, (entry) =>
    getClubSelectionWeight({
      probability: entry.probability,
    }),
  );

  const coachesStartedAt = Date.now();

  /* UNA sola consulta agrupada para TODOS los clubes candidatos:
     la relacion real coach<->club es el campo dinámico del
     documento currentTeam.teamId + currentTeam.teamType: "club"
     (el mismo filtro exacto de la version secuencial). Se agrupa
     en memoria por teamId y se recorre el MISMO orden ponderado:
     el primer club con entrenadores recibe la entrada, como en
     el bucle secuencial original. */
  const coaches = await Coach.find({
    "currentTeam.teamId": {
      $in: orderedEntries.map((entry) => entry.club._id),
    },
    "currentTeam.teamType": "club",
  })
    .select("_id fullName shortName profileImage currentTeam")
    .lean();

  if (timings) {
    timings.coachesMs += Date.now() - coachesStartedAt;
  }

  const coachesByTeamId = new Map();

  for (const coach of coaches) {
    const teamId = coach?.currentTeam?.teamId;

    if (teamId == null) continue;

    const teamKey = String(teamId);

    if (!coachesByTeamId.has(teamKey)) {
      coachesByTeamId.set(teamKey, []);
    }

    coachesByTeamId.get(teamKey).push(coach);
  }

  for (const clubEntry of orderedEntries) {
    const clubCoaches = coachesByTeamId.get(String(clubEntry.club._id));

    if (!clubCoaches || !clubCoaches.length) continue;

    entries.push({
      type: "coach",
      club: clubEntry.club,
      probability: clubEntry.probability,
      competitionProbability: clubEntry.competitionProbability,
      answers: clubCoaches.map(mapCoach),
    });

    return;
  }
}

/* =========================================================
   JUGADORES DE LOS CLUBES SELECCIONADOS
   Antes: una Player.find POR club (hasta 11 consultas), cada
   una con sort popularity: -1 y SIN limite (trae todos).
   Ahora: UNA consulta con $in + el mismo sort global. Agrupar
   en orden de llegada preserva, para cada club, el mismo orden
   por popularidad y la misma composicion de respuestas (la
   ordenacion global es estable y cada jugador pertenece a UN
   solo currentClub.clubId). No altera probabilidades ni
   seleccion: la composicion por club es identica.
   ========================================================= */

async function buildClubEntries({ randomizedClubs, timings }) {
  const playersStartedAt = Date.now();

  const players = await Player.find({
    "currentClub.clubId": {
      $in: randomizedClubs.map(({ club }) => club._id),
    },
  })
    .select(
      "_id fullName shortName profileImage currentClub positions popularity",
    )
    .sort({ popularity: -1 })
    .lean();

  if (timings) {
    timings.playersMs += Date.now() - playersStartedAt;
  }

  const playersByClubId = new Map();

  for (const player of players) {
    const clubId = player?.currentClub?.clubId;

    if (clubId == null) continue;

    const clubKey = String(clubId);

    if (!playersByClubId.has(clubKey)) {
      playersByClubId.set(clubKey, []);
    }

    playersByClubId.get(clubKey).push(player);
  }

  const entries = [];

  for (const { club, league } of randomizedClubs) {
    const clubPlayers = playersByClubId.get(String(club._id));

    if (!clubPlayers || !clubPlayers.length) continue;

    entries.push({
      type: "club",
      club: {
        _id: club._id,
        name: club.name,
        shortName: club.shortName,
        slug: club.slug,
        logoUrl: club.logoUrl,
        country: club.country,
      },
      probability: club.probability,
      competitionProbability: league.probability,
      answers: clubPlayers.map(mapClubPlayer),
    });
  }

  return entries;
}

// =========================================================
// TEAM ELITE / UEFA
// Lógica compartida para seleccionar ligas y clubes.
// =========================================================

async function generateTeamClubContent({
  context,
  scopeId,
  gameType,
  confederation = null,
}) {
  const startedAt = Date.now();
  const timings = createRunTimings();

  const leagueMatch = {
    type: "league",
    scope: "club",
    // Antes: > 0.9
    probability: { $gt: 0.8 },
  };

  if (confederation) {
    leagueMatch.confederation = confederation;
  }

  const leagues = await Competition.find(leagueMatch).lean();

  if (!leagues.length) {
    logTeamRun(gameType, timings, Date.now() - startedAt, "no-leagues");

    return createEmptyContent({
      context,
      scopeId,
      gameType,
      suffix: "no-leagues",
    });
  }

  const orderedLeagues = weightedShuffle(leagues, getLeagueSelectionWeight);

  timings.leaguesEvaluated = orderedLeagues.length;

  const candidatesByLeague = [];

  for (const league of orderedLeagues) {
    const clubsSelectionStartedAt = Date.now();

    /* UNA sola consulta por liga. Antes eran dos con el MISMO
       conjunto resultante: Club.find(leagueId + probabilidad)
       para obtener los candidatos y Club.aggregate re-macheando
       los MISMOS ids con la MISMA probabilidad ($in construido
       con el resultado del find) para exigir jugadores. El
       $match por leagueId + probabilidad es equivalente al $in
       previo: selecciona exactamente los mismos clubes, y el
       $lookup de playersCheck se conserva identico. */
    const clubsWithPlayers = await Club.aggregate([
      {
        $match: {
          leagueId: league._id,
          probability: { $gt: 0.3 },
        },
      },
      {
        $lookup: {
          from: "players",
          let: { clubId: "$_id" },
          pipeline: [
            {
              $match: {
                $expr: {
                  $eq: ["$currentClub.clubId", "$$clubId"],
                },
              },
            },
            { $limit: 1 },
            { $project: { _id: 1 } },
          ],
          as: "playersCheck",
        },
      },
      {
        $match: {
          "playersCheck.0": { $exists: true },
        },
      },
      {
        $project: CLUB_AGGREGATE_PROJECTION,
      },
    ]);

    timings.clubsSelectionMs += Date.now() - clubsSelectionStartedAt;

    if (!clubsWithPlayers.length) continue;

    candidatesByLeague.push({
      league,
      clubs: weightedShuffle(clubsWithPlayers, getClubSelectionWeight),
    });
  }

  timings.leaguesWithCandidates = candidatesByLeague.length;

  if (!candidatesByLeague.length) {
    logTeamRun(gameType, timings, Date.now() - startedAt, "no-clubs");

    return createEmptyContent({
      context,
      scopeId,
      gameType,
      suffix: "no-clubs",
    });
  }

  const randomizedClubs = selectClubsByLeague(candidatesByLeague, 11);

  timings.clubsSelected = randomizedClubs.length;

  const entries = await buildClubEntries({ randomizedClubs, timings });

  await appendCoachEntry(entries, timings);

  logTeamRun(gameType, timings, Date.now() - startedAt);

  return {
    type: "generated",
    gameType,
    context,
    scopeId: scopeId || null,
    generatedAt: Date.now(),
    seed: `${context}-${scopeId || "global"}-${gameType}-${Date.now()}`,
    payload: {
      entries: shuffle(entries),
    },
  };
}

// =========================================================
// TEAM ELITE
// Cualquier confederación.
// Ligas: probability > 0.8.
// Clubes: probability > 0.3.
// Los clubes más populares tienen mayor peso.
// =========================================================

export async function generateTeamEliteContent({ context, scopeId }) {
  return generateTeamClubContent({
    context,
    scopeId,
    gameType: "team-elite",
  });
}

// =========================================================
// TEAM UEFA
// Solo competiciones UEFA.
// Ligas: probability > 0.8.
// Clubes: probability > 0.3.
// =========================================================

export async function generateTeamUefaContent({ context, scopeId }) {
  return generateTeamClubContent({
    context,
    scopeId,
    gameType: "team-uefa",
    confederation: "UEFA",
  });
}

// =========================================================
// TEAM CONMEBOL
// Ligas CONMEBOL: probability > 0.
// Se reduce moderadamente el mínimo de los clubes.
// Se favorece la popularidad al ordenar los candidatos.
// =========================================================

export async function generateTeamConmebolContent({ context, scopeId }) {
  const startedAt = Date.now();
  const timings = createRunTimings();

  const leagues = await Competition.find({
    type: "league",
    scope: "club",
    confederation: "CONMEBOL",
    probability: { $gt: 0 },
  }).lean();

  if (!leagues.length) {
    logTeamRun("team-conmebol", timings, Date.now() - startedAt, "no-leagues");

    return createEmptyContent({
      context,
      scopeId,
      gameType: "team-conmebol",
      suffix: "no-leagues",
    });
  }

  const orderedLeagues = weightedShuffle(leagues, getLeagueSelectionWeight);

  timings.leaguesEvaluated = orderedLeagues.length;

  const candidatesByLeague = [];

  for (const league of orderedLeagues) {
    const originalMinProbability = getConmebolClubMinProbability(
      league.country,
    );

    // Se baja el mínimo en 0.15 para ampliar el grupo de candidatos.
    // El límite de 0.3 evita incluir clubes con una probabilidad
    // demasiado baja.
    const minProbability = Math.max(
      0.3,
      (Number(originalMinProbability) || 0) - 0.15,
    );

    const clubsSelectionStartedAt = Date.now();

    /* UNA sola consulta por liga, con el MISMO rango $gte de
       probabilidad que usaban el Club.find y el Club.aggregate
       previos (ambos con la misma condicion). Equivalencia
       identica al caso elite/uefa. */
    const clubsWithPlayers = await Club.aggregate([
      {
        $match: {
          leagueId: league._id,
          probability: { $gte: minProbability },
        },
      },
      {
        $lookup: {
          from: "players",
          let: { clubId: "$_id" },
          pipeline: [
            {
              $match: {
                $expr: {
                  $eq: ["$currentClub.clubId", "$$clubId"],
                },
              },
            },
            { $limit: 1 },
            { $project: { _id: 1 } },
          ],
          as: "playersCheck",
        },
      },
      {
        $match: {
          "playersCheck.0": { $exists: true },
        },
      },
      {
        $project: CLUB_AGGREGATE_PROJECTION,
      },
    ]);

    timings.clubsSelectionMs += Date.now() - clubsSelectionStartedAt;

    if (!clubsWithPlayers.length) continue;

    candidatesByLeague.push({
      league,
      clubs: weightedShuffle(clubsWithPlayers, getClubSelectionWeight),
    });
  }

  timings.leaguesWithCandidates = candidatesByLeague.length;

  if (!candidatesByLeague.length) {
    logTeamRun("team-conmebol", timings, Date.now() - startedAt, "no-clubs");

    return createEmptyContent({
      context,
      scopeId,
      gameType: "team-conmebol",
      suffix: "no-clubs",
    });
  }

  const randomizedClubs = selectClubsByLeague(candidatesByLeague, 11);

  timings.clubsSelected = randomizedClubs.length;

  const entries = await buildClubEntries({ randomizedClubs, timings });

  if (!entries.length) {
    logTeamRun(
      "team-conmebol",
      timings,
      Date.now() - startedAt,
      "no-valid-entries",
    );

    return createEmptyContent({
      context,
      scopeId,
      gameType: "team-conmebol",
      suffix: "no-valid-entries",
    });
  }

  await appendCoachEntry(entries, timings);

  logTeamRun("team-conmebol", timings, Date.now() - startedAt);

  return {
    type: "generated",
    gameType: "team-conmebol",
    context,
    scopeId: scopeId || null,
    generatedAt: Date.now(),
    seed: `${context}-${scopeId || "global"}-team-conmebol-${Date.now()}`,
    payload: {
      entries: shuffle(entries),
    },
  };
}

// =========================================================
// TEAM WORLD CUP CLUBS
// Clubes con probability >= 0.7 y al menos tres jugadores
// actuales con worldCup: true.
// La popularidad del club tiene más peso en la selección.
// =========================================================

export async function generateTeamWorldCupClubsContent({ context, scopeId }) {
  const clubs = await Club.aggregate([
    {
      $lookup: {
        from: "players",
        let: { clubId: "$_id" },
        pipeline: [
          {
            $match: {
              $expr: {
                $eq: ["$currentClub.clubId", "$$clubId"],
              },
              worldCup: true,
            },
          },
          {
            $project: {
              _id: 1,
              fullName: 1,
              shortName: 1,
              profileImage: 1,
              positions: 1,
              popularity: 1,
              currentClub: 1,
            },
          },
        ],
        as: "worldCupPlayers",
      },
    },
    {
      $addFields: {
        worldCupCount: {
          $size: "$worldCupPlayers",
        },
      },
    },
    {
      $match: {
        probability: { $gte: 0.7 },
        worldCupCount: { $gte: 3 },
      },
    },
  ]);

  if (!clubs.length) {
    return createEmptyContent({
      context,
      scopeId,
      gameType: "team-worldcup-clubs",
      suffix: "no-clubs",
    });
  }

  const weighted = clubs
    .map((club) => ({
      ...club,
      weight:
        Math.pow(Math.max(0, Number(club.probability) || 0), 2) *
        (0.8 + Math.random() * 0.4) *
        Math.sqrt(Math.max(1, club.worldCupCount)),
    }))
    .sort((a, b) => b.weight - a.weight);

  const selectedClubs = weighted.slice(0, Math.min(15, weighted.length));

  const entries = selectedClubs.map((club) => ({
    type: "club",
    club: {
      _id: club._id,
      name: club.name,
      shortName: club.shortName,
      slug: club.slug,
      logoUrl: club.logoUrl,
      country: club.country,
    },
    probability: club.probability,
    worldCupCount: club.worldCupCount,
    answers: club.worldCupPlayers
      .sort((a, b) => (b.popularity || 0) - (a.popularity || 0))
      .map(mapClubPlayer),
  }));

  return {
    type: "generated",
    gameType: "team-worldcup-clubs",
    context,
    scopeId: scopeId || null,
    generatedAt: Date.now(),
    seed: `${context}-${scopeId || "global"}-${new Date().toDateString()}`,
    payload: {
      entries,
    },
  };
}

// =========================================================
// TEAM NATIONAL
// Selecciones con probability >= 0.25 y jugadores
// actuales con worldCup: true.
// =========================================================

export async function generateTeamNationalContent({ context, scopeId }) {
  const teams = await NationalTeam.aggregate([
    {
      $lookup: {
        from: "players",
        let: {
          teamCode: "$country.code",
          teamName: "$country.name",
        },
        pipeline: [
          {
            $match: {
              worldCup: true,
              $expr: {
                $or: [
                  {
                    $eq: [
                      { $arrayElemAt: ["$nationalities.code", 0] },
                      "$$teamCode",
                    ],
                  },
                  {
                    $eq: [
                      { $arrayElemAt: ["$nationalities.name", 0] },
                      "$$teamName",
                    ],
                  },
                ],
              },
            },
          },
          {
            $project: {
              _id: 1,
              fullName: 1,
              shortName: 1,
              profileImage: 1,
              positions: 1,
              popularity: 1,
              nationalities: 1,
            },
          },
        ],
        as: "worldCupPlayers",
      },
    },
    {
      $addFields: {
        worldCupCount: {
          $size: "$worldCupPlayers",
        },
      },
    },
    {
      $match: {
        probability: { $gte: 0.25 },
        worldCupCount: { $gte: 1 },
      },
    },
  ]);

  if (!teams.length) {
    return createEmptyContent({
      context,
      scopeId,
      gameType: "team-national",
      suffix: "no-teams",
    });
  }

  const pool = teams
    .map((team) => ({
      ...team,
      score:
        Math.pow(Math.max(0, Number(team.probability) || 0), 1.5) *
        (0.85 + Math.random() * 0.3),
    }))
    .sort((a, b) => b.score - a.score);

  const selected = [];
  let eliteCount = 0;

  for (const team of pool) {
    const elite = (team.probability || 0) >= 0.9;

    if (elite && eliteCount >= 3) {
      continue;
    }

    selected.push(team);

    if (elite) {
      eliteCount++;
    }

    if (selected.length >= 11) {
      break;
    }
  }

  if (selected.length < 11) {
    const remaining = teams.filter(
      (team) =>
        !selected.some(
          (selectedTeam) => String(selectedTeam._id) === String(team._id),
        ),
    );

    const orderedRemaining = weightedShuffle(remaining, (team) =>
      Math.pow(Math.max(0, Number(team.probability) || 0), 1.5),
    );

    selected.push(...orderedRemaining.slice(0, 11 - selected.length));
  }

  const entries = selected
    .filter((team) => team.worldCupPlayers?.length)
    .map((team) => ({
      type: "national-team",
      nationalTeam: {
        _id: team._id,
        name: team.name,
        shortName: team.shortName,
        code: team.code,
        logoUrl: team.logoUrl,
        flagImage: team.flagImage || team.country?.flagImage,
        confederation: team.confederation,
      },
      probability: team.probability,
      answers: team.worldCupPlayers
        .sort((a, b) => (b.popularity || 0) - (a.popularity || 0))
        .map((player) => ({
          _id: player._id,
          type: "player",
          fullName: player.fullName,
          shortName: player.shortName,
          profileImage: player.profileImage,
          positions: player.positions || [],
          popularity: player.popularity || 0,
          nationalities: player.nationalities || [],
        })),
    }));

  return {
    type: "generated",
    gameType: "team-national",
    context,
    scopeId: scopeId || null,
    generatedAt: Date.now(),
    seed: `${context}-${scopeId || "global"}-${new Date().toDateString()}`,
    payload: {
      entries,
    },
  };
}
