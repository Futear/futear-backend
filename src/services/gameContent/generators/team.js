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

async function appendCoachEntry(entries) {
  if (!entries.length) return;

  const clubEntries = entries.filter((entry) => entry.type === "club");

  if (!clubEntries.length) return;

  // Intentar primero con los clubes seleccionados más populares.
  const orderedEntries = weightedShuffle(clubEntries, (entry) =>
    getClubSelectionWeight({
      probability: entry.probability,
    }),
  );

  for (const clubEntry of orderedEntries) {
    const coaches = await Coach.find({
      "currentTeam.teamId": clubEntry.club._id,
      "currentTeam.teamType": "club",
    })
      .select("_id fullName shortName profileImage currentTeam")
      .lean();

    if (!coaches.length) continue;

    entries.push({
      type: "coach",
      club: clubEntry.club,
      probability: clubEntry.probability,
      competitionProbability: clubEntry.competitionProbability,
      answers: coaches.map(mapCoach),
    });

    return;
  }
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
    return createEmptyContent({
      context,
      scopeId,
      gameType,
      suffix: "no-leagues",
    });
  }

  const orderedLeagues = weightedShuffle(leagues, getLeagueSelectionWeight);

  const candidatesByLeague = [];

  for (const league of orderedLeagues) {
    const clubs = await Club.find({
      leagueId: league._id,
      // Antes: > 0.5
      probability: { $gt: 0.3 },
    }).lean();

    if (!clubs.length) continue;

    const clubsWithPlayers = await Club.aggregate([
      {
        $match: {
          _id: {
            $in: clubs.map((club) => club._id),
          },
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
        $project: {
          _id: 1,
          name: 1,
          shortName: 1,
          slug: 1,
          logoUrl: 1,
          country: 1,
          probability: 1,
          leagueId: 1,
        },
      },
    ]);

    if (!clubsWithPlayers.length) continue;

    candidatesByLeague.push({
      league,
      clubs: weightedShuffle(clubsWithPlayers, getClubSelectionWeight),
    });
  }

  if (!candidatesByLeague.length) {
    return createEmptyContent({
      context,
      scopeId,
      gameType,
      suffix: "no-clubs",
    });
  }

  const randomizedClubs = selectClubsByLeague(candidatesByLeague, 11);

  const entries = [];

  for (const { club, league } of randomizedClubs) {
    const players = await Player.find({
      "currentClub.clubId": club._id,
    })
      .select(
        "_id fullName shortName profileImage currentClub positions popularity",
      )
      .sort({ popularity: -1 })
      .lean();

    if (!players.length) continue;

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
      answers: players.map(mapClubPlayer),
    });
  }

  await appendCoachEntry(entries);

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
  const leagues = await Competition.find({
    type: "league",
    scope: "club",
    confederation: "CONMEBOL",
    probability: { $gt: 0 },
  }).lean();

  if (!leagues.length) {
    return createEmptyContent({
      context,
      scopeId,
      gameType: "team-conmebol",
      suffix: "no-leagues",
    });
  }

  const orderedLeagues = weightedShuffle(leagues, getLeagueSelectionWeight);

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

    const clubs = await Club.find({
      leagueId: league._id,
      probability: { $gte: minProbability },
    }).lean();

    if (!clubs.length) continue;

    const clubsWithPlayers = await Club.aggregate([
      {
        $match: {
          _id: {
            $in: clubs.map((club) => club._id),
          },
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
        $project: {
          _id: 1,
          name: 1,
          shortName: 1,
          slug: 1,
          logoUrl: 1,
          country: 1,
          probability: 1,
          leagueId: 1,
        },
      },
    ]);

    if (!clubsWithPlayers.length) continue;

    candidatesByLeague.push({
      league,
      clubs: weightedShuffle(clubsWithPlayers, getClubSelectionWeight),
    });
  }

  if (!candidatesByLeague.length) {
    return createEmptyContent({
      context,
      scopeId,
      gameType: "team-conmebol",
      suffix: "no-clubs",
    });
  }

  const randomizedClubs = selectClubsByLeague(candidatesByLeague, 11);

  const entries = [];

  for (const { club, league } of randomizedClubs) {
    const players = await Player.find({
      "currentClub.clubId": club._id,
    })
      .select(
        "_id fullName shortName profileImage currentClub positions popularity",
      )
      .sort({ popularity: -1 })
      .lean();

    if (!players.length) continue;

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
      answers: players.map(mapClubPlayer),
    });
  }

  if (!entries.length) {
    return createEmptyContent({
      context,
      scopeId,
      gameType: "team-conmebol",
      suffix: "no-valid-entries",
    });
  }

  await appendCoachEntry(entries);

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
