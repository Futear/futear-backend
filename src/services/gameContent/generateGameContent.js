import mongoose from "mongoose";

import Player from "../../models/Player.js";
import Coach from "../../models/Coach.js";
import Club from "../../models/Club.js";
import Competition from "../../models/Competition.js";
import NationalTeam from "../../models/NationalTeam.js";

function parseMoreOrLessGameType(gameType) {
  if (!gameType.startsWith("more-or-less-")) return null;

  const stat = gameType.replace("more-or-less-", "");

  return {
    family: "moreOrLess",
    statKey: stat,
  };
}

export async function generateGameContent({ gameType, context, scopeId }) {
  /* =============================
     TEAM ELITE
  ============================= */

  if (gameType === "team-elite") {
    const eliteContent = await generateTeamUefaContent({
      context,
      scopeId,
    });
    return eliteContent;
  }

  const moreOrLess = parseMoreOrLessGameType(gameType);

  if (moreOrLess) {
    return generateMoreOrLessContent({
      context,
      scopeId,
      statKey: moreOrLess.statKey,
      gameType,
    });
  }

  if (gameType === "team-conmebol") {
    const conmebolContent = await generateTeamConmebolContent({
      context,
      scopeId,
    });
    return conmebolContent;
  }

  if (gameType === "team-worldcup-clubs") {
    return generateTeamWorldCupClubsContent({
      context,
      scopeId,
    });
  }

  if (gameType === "team-national") {
    return generateTeamNationalContent({
      context,
      scopeId,
    });
  }

  /* =============================
     GRID
  ============================= */

  if (gameType === "grid-clubs") {
    return generateGridClubsContent({
      context,
      scopeId,
    });
  }

  if (gameType === "grid-leagues") {
    return generateGridLeaguesContent({
      context,
      scopeId,
    });
  }

  if (gameType === "grid-mixed") {
    return generateGridMixedContent({
      context,
      scopeId,
    });
  }

  /* =============================
     FALLBACK
  ============================= */

  return null;
}

async function generateMoreOrLessContent({
  context,
  scopeId,
  statKey,
  gameType,
}) {
  const WORLD_CUP_ID = "6a107dd9cb50dee2e3de8b55";
  const worldCupObjectId = new mongoose.Types.ObjectId(WORLD_CUP_ID);

  /* =========================
     GET HISTORICAL PLAYERS
  ========================= */

  const players = await Player.aggregate([
    {
      $match: {
        "competitionStats.competitionId": worldCupObjectId,
      },
    },

    {
      $project: {
        _id: 1,
        fullName: 1,
        shortName: 1,
        profileImage: 1,
        popularity: 1,
        positions: 1,
        currentClub: 1,
        competitionStats: 1,
      },
    },

    {
      $sample: {
        size: 100,
      },
    },
  ]);

  if (!players || players.length === 0) {
    return {
      type: "generated",
      gameType,
      context,
      scopeId: scopeId || null,
      generatedAt: Date.now(),
      seed: `${context}-${scopeId || "global"}-${statKey}-empty`,
      payload: {
        players: [],
        statKey,
      },
    };
  }

  /* =========================
     EXTRACT WORLD CUP STATS
  ========================= */

  const normalized = players.map((p) => {
    const wcStats =
      (p.competitionStats || []).find(
        (c) => String(c.competitionId) === WORLD_CUP_ID,
      ) || {};

    return {
      _id: p._id,
      fullName: p.fullName,
      shortName: p.shortName,
      profileImage: p.profileImage,
      popularity: p.popularity || 0,
      positions: p.positions || [],

      stats: {
        goals: wcStats.goals || 0,
        appearances: wcStats.appearances || 0,
        assists: wcStats.assists || 0,
        yellowCards: wcStats.yellowCards || 0,
        redCards: wcStats.redCards || 0,
        minutesPlayed: wcStats.minutesPlayed || 0,
      },

      currentClub: p.currentClub,
    };
  });

  /* =========================
     RESPONSE
  ========================= */

  return {
    type: "generated",
    gameType,
    context,
    scopeId: scopeId || null,
    generatedAt: Date.now(),
    seed: `${context}-${scopeId || "global"}-${statKey}-${Date.now()}`,

    payload: {
      players: normalized,
      statKey,
    },
  };
}

/* =========================================================
   TEAM UEFA
========================================================= */

async function generateTeamUefaContent({ context, scopeId }) {
  /* =============================
     RANDOM ELITE CLUBS
  ============================= */

  const clubs = await Club.aggregate([
    {
      $lookup: {
        from: "competitions",
        localField: "leagueId",
        foreignField: "_id",
        as: "league",
      },
    },

    {
      $unwind: "$league",
    },

    {
      $match: {
        probability: 1,

        "league.probability": 1,

        "league.scope": "club",

        "league.type": "league",

        "league.confederation": "UEFA",
      },
    },

    {
      $lookup: {
        from: "players",
        let: {
          clubId: "$_id",
        },
        pipeline: [
          {
            $match: {
              $expr: {
                $eq: ["$currentClub.clubId", "$$clubId"],
              },
            },
          },

          {
            $limit: 1,
          },
        ],
        as: "playersCheck",
      },
    },

    {
      $match: {
        "playersCheck.0": {
          $exists: true,
        },
      },
    },

    {
      $sample: {
        size: 11,
      },
    },
  ]);

  if (!clubs.length) {
    return null;
  }

  /* =============================
     BUILD ENTRIES
  ============================= */

  const entries = [];

  for (const club of clubs) {
    const players = await Player.find({
      "currentClub.clubId": club._id,
    })
      .select(
        `
        _id
        fullName
        shortName
        profileImage
        currentClub
        positions
        popularity
      `,
      )
      .sort({
        popularity: -1,
      })
      .lean();

    if (!players.length) {
      continue;
    }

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

      probability: 1,

      competitionProbability: 1,

      answers: players.map((player) => ({
        _id: player._id,

        type: "player",

        fullName: player.fullName,
        shortName: player.shortName,

        profileImage: player.profileImage,

        positions: player.positions || [],

        popularity: player.popularity || 0,

        currentClub: player.currentClub,
      })),
    });
  }

  /* =============================
     COACH ENTRY
  ============================= */

  const coachClub = clubs[Math.floor(Math.random() * clubs.length)];

  const coaches = await Coach.find({
    "currentTeam.teamId": coachClub._id,
    "currentTeam.teamType": "club",
  })
    .select(
      `
      _id
      fullName
      shortName
      profileImage
      currentTeam
    `,
    )
    .lean();

  if (coaches.length) {
    entries.push({
      type: "coach",

      club: {
        _id: coachClub._id,
        name: coachClub.name,
        shortName: coachClub.shortName,
        slug: coachClub.slug,
        logoUrl: coachClub.logoUrl,
        country: coachClub.country,
      },

      probability: 1,

      competitionProbability: 1,

      answers: coaches.map((coach) => ({
        _id: coach._id,

        type: "coach",

        fullName: coach.fullName,
        shortName: coach.shortName,

        profileImage: coach.profileImage,

        currentTeam: coach.currentTeam,
      })),
    });
  }

  /* =============================
     RESPONSE
  ============================= */

  return {
    type: "generated",

    gameType: "team-elite",

    context,

    scopeId: scopeId || null,

    generatedAt: Date.now(),

    seed: `${context}-${scopeId || "global"}-${new Date().toDateString()}`,

    payload: {
      entries,
    },
  };
}

/* =========================================================
   TEAM CONMEBOL
========================================================= */

async function generateTeamConmebolContent({ context, scopeId }) {
  /* =========================================================
     1. GET CONMEBOL LEAGUES
  ========================================================= */

  const leagues = await mongoose
    .model("Competition")
    .find({
      type: "league",
      scope: "club",
      confederation: "CONMEBOL",
      "country.name": "Argentina",
      probability: { $gte: 0.1 },
    })
    .lean();

  if (!leagues.length) {
    return null;
  }

  /* =========================================================
     2. GET CLUBS PER LEAGUE (FILTER + WEIGHTED RANDOM)
  ========================================================= */

  const selectedClubs = [];

  for (const league of leagues) {
    const isArgentina = league.country?.name === "Argentina";

    const minProb = isArgentina ? 0.7 : 0.5;
    const maxClubs = isArgentina ? 8 : 4;

    const clubs = await Club.find({
      leagueId: league._id,
      probability: { $gte: minProb },
    }).lean();

    if (!clubs.length) continue;

    // weighted shuffle (probability influye)
    const weighted = clubs
      .map((c) => ({
        ...c,
        weight: Math.random() * (c.probability || 1),
      }))
      .sort((a, b) => b.weight - a.weight);

    const take = Math.min(maxClubs, weighted.length);

    selectedClubs.push(...weighted.slice(0, take));
  }

  /* =========================================================
     3. FALLBACK (CLAVE PARA EVITAR NULL)
  ========================================================= */

  if (!selectedClubs.length) {
    const fallbackClubs = await Club.find({
      confederation: "CONMEBOL",
      probability: { $gte: 0.3 },
    })
      .limit(10)
      .lean();

    selectedClubs.push(...fallbackClubs);
  }

  if (!selectedClubs.length) {
    return {
      type: "generated",
      gameType: "team-conmebol",
      context,
      scopeId: scopeId || null,
      generatedAt: Date.now(),
      seed: "fallback",
      payload: { entries: [] },
    };
  }

  /* =========================================================
     4. BUILD ENTRIES (PLAYERS LIKE ELITE)
  ========================================================= */

  const entries = [];

  for (const club of selectedClubs) {
    const players = await Player.find({
      "currentClub.clubId": club._id,
    })
      .select(
        `
        _id
        fullName
        shortName
        profileImage
        currentClub
        positions
        popularity
      `,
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
      answers: players.map((p) => ({
        _id: p._id,
        type: "player",
        fullName: p.fullName,
        shortName: p.shortName,
        profileImage: p.profileImage,
        positions: p.positions || [],
        popularity: p.popularity || 0,
        currentClub: p.currentClub,
      })),
    });
  }

  /* =========================================================
     5. FINAL GUARANTEE (EVITA EMPTY RESPONSE)
  ========================================================= */

  if (!entries.length) {
    return {
      type: "generated",
      gameType: "team-conmebol",
      context,
      scopeId: scopeId || null,
      generatedAt: Date.now(),
      seed: `${context}-fallback-final`,
      payload: { entries: [] },
    };
  }

  /* =========================================================
     6. COACH (OPTIONAL SAFE)
  ========================================================= */

  const coachClub =
    selectedClubs[Math.floor(Math.random() * selectedClubs.length)];

  const coaches = await Coach.find({
    "currentTeam.teamId": coachClub._id,
    "currentTeam.teamType": "club",
  }).lean();

  if (coaches.length) {
    entries.push({
      type: "coach",
      club: {
        _id: coachClub._id,
        name: coachClub.name,
        shortName: coachClub.shortName,
        slug: coachClub.slug,
        logoUrl: coachClub.logoUrl,
        country: coachClub.country,
      },
      answers: coaches.map((c) => ({
        _id: c._id,
        type: "coach",
        fullName: c.fullName,
        shortName: c.shortName,
        profileImage: c.profileImage,
        currentTeam: c.currentTeam,
      })),
    });
  }

  /* =========================================================
     7. RESPONSE
  ========================================================= */

  return {
    type: "generated",
    gameType: "team-conmebol",
    context,
    scopeId: scopeId || null,
    generatedAt: Date.now(),
    seed: `${context}-${scopeId || "global"}-${new Date().toDateString()}`,
    payload: { entries },
  };
}

async function generateTeamWorldCupClubsContent({ context, scopeId }) {
  const clubs = await Club.aggregate([
    {
      $lookup: {
        from: "players",
        let: {
          clubId: "$_id",
        },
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
        probability: {
          $gte: 0.7,
        },

        worldCupCount: {
          $gte: 3,
        },
      },
    },
  ]);

  if (!clubs.length) {
    return null;
  }

  const weighted = clubs
    .map((club) => ({
      ...club,
      weight: Math.random() * (club.probability || 1) * club.worldCupCount,
    }))
    .sort((a, b) => b.weight - a.weight);

  const selectedClubs = weighted.slice(0, Math.min(15, weighted.length));

  const entries = [];

  for (const club of selectedClubs) {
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

      worldCupCount: club.worldCupCount,

      answers: club.worldCupPlayers
        .sort((a, b) => (b.popularity || 0) - (a.popularity || 0))
        .map((player) => ({
          _id: player._id,

          type: "player",

          fullName: player.fullName,
          shortName: player.shortName,

          profileImage: player.profileImage,

          positions: player.positions || [],

          popularity: player.popularity || 0,

          currentClub: player.currentClub,
        })),
    });
  }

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

async function generateTeamNationalContent({ context, scopeId }) {
  /* =====================================
     GET WORLD CUP NATIONAL TEAMS
  ===================================== */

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
        worldCupCount: { $size: "$worldCupPlayers" },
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
    return null;
  }

  /* =====================================
     WEIGHTED RANDOM
  ===================================== */

  const pool = teams.map((team) => ({
    ...team,
    score: (team.probability || 0.5) * (0.7 + Math.random() * 0.6),
  }));

  pool.sort((a, b) => b.score - a.score);

  /* =====================================
     LIMIT TOP TEAMS
  ===================================== */

  const selected = [];
  const eliteIds = [];

  for (const team of pool) {
    const elite = (team.probability || 0) >= 0.9;

    if (elite && eliteIds.length >= 3) continue;

    selected.push(team);

    if (elite) eliteIds.push(team._id);

    if (selected.length >= 11) break;
  }

  /* =====================================
     FALLBACK (IMPORTANTE)
  ===================================== */

  if (selected.length < 11) {
    const missing = 11 - selected.length;

    const remaining = teams.filter(
      (t) => !selected.some((s) => String(s._id) === String(t._id)),
    );

    selected.push(...remaining.slice(0, missing));
  }

  /* =====================================
     BUILD ENTRIES
  ===================================== */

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

/* =========================================================
   GRIDS
========================================================= */

async function generateGridClubsContent({ context, scopeId }) {
  return {
    type: "generated",

    gameType: "grid-clubs",

    context,

    scopeId: scopeId || null,

    generatedAt: Date.now(),

    seed: `${context}-${scopeId || "global"}-grid-clubs`,

    payload: {},
  };
}

async function generateGridLeaguesContent({ context, scopeId }) {
  return {
    type: "generated",

    gameType: "grid-leagues",

    context,

    scopeId: scopeId || null,

    generatedAt: Date.now(),

    seed: `${context}-${scopeId || "global"}-grid-leagues`,

    payload: {},
  };
}

async function generateGridMixedContent({ context, scopeId }) {
  return {
    type: "generated",

    gameType: "grid-mixed",

    context,

    scopeId: scopeId || null,

    generatedAt: Date.now(),

    seed: `${context}-${scopeId || "global"}-grid-mixed`,

    payload: {},
  };
}
