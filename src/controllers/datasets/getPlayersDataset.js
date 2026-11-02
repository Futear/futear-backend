import Player from "../../models/Player.js";
import Club from "../../models/Club.js";

import { getTTLForPeriod } from "../../utils/periodHelpers.js";

export const getPlayersDataset = async (req, res) => {
  try {
    const { context, entityId } = req.query;

    if (context !== "club" || !entityId) {
      return res.status(400).json({
        error: "Este endpoint requiere context=club y entityId",
      });
    }

    // =======================================================
    // PLAYERS
    // =======================================================

    const players = await Player.find(
      {
        "careerHistory.clubId": entityId,
      },
      {
        fullName: 1,
        shortName: 1,
        positions: 1,
        profileImage: 1,
        nationalities: 1,

        // 🔥 POPULARITY
        popularity: 1,

        careerHistory: 1,
        clubStats: 1,
      },
    ).lean();

    // =======================================================
    // CLUB MAP
    // =======================================================

    const allClubIds = new Set();

    for (const p of players) {
      for (const ch of p.careerHistory || []) {
        if (ch.clubId) {
          allClubIds.add(ch.clubId.toString());
        }
      }
    }

    const clubs = await Club.find(
      {
        _id: {
          $in: Array.from(allClubIds),
        },
      },
      {
        leagueId: 1,
      },
    ).lean();

    const clubMap = new Map(clubs.map((c) => [c._id.toString(), c]));

    // =======================================================
    // NORMALIZE
    // =======================================================

    const normalizedPlayers = [];
    const clubPlayers = {};
    const clubStats = [];

    clubPlayers[entityId] = [];

    for (const p of players) {
      const playerId = p._id.toString();

      const clubsSet = new Set();
      const leaguesSet = new Set();

      for (const ch of p.careerHistory || []) {
        if (!ch.clubId) continue;

        const clubId = ch.clubId.toString();

        clubsSet.add(clubId);

        const club = clubMap.get(clubId);

        if (club?.leagueId) {
          leaguesSet.add(club.leagueId.toString());
        }
      }

      // =====================================================
      // PLAYER DATASET ITEM
      // =====================================================

      normalizedPlayers.push({
        _id: playerId,

        fullName: p.fullName,
        shortName: p.shortName,

        positions: p.positions,
        profileImage: p.profileImage,
        nationalities: p.nationalities,

        // 🔥 POPULARITY
        popularity: Number(p.popularity) || 0,

        clubs: Array.from(clubsSet),
        leagues: Array.from(leaguesSet),
      });

      // =====================================================
      // CLUB PLAYERS
      // =====================================================

      clubPlayers[entityId].push(playerId);

      // =====================================================
      // CLUB STATS
      // =====================================================

      const stats = (p.clubStats || []).filter(
        (s) => s.clubId?.toString() === entityId,
      );

      for (const s of stats) {
        clubStats.push({
          playerId,
          clubId: entityId,

          matches: s.appearances,
          goals: s.goals,
          assists: s.assists,

          yellowCards: s.yellowCards,
          redCards: s.redCards,

          actionImage: s.actionImage || null,
        });
      }
    }

    // =======================================================
    // CACHE
    // =======================================================

    const ttl = getTTLForPeriod("weekly");

    res.setHeader(
      "Cache-Control",
      `public, max-age=${ttl}, stale-while-revalidate=86400`,
    );

    // =======================================================
    // RESPONSE
    // =======================================================

    return res.json({
      version: 4,
      updatedAt: Date.now(),

      players: normalizedPlayers,

      clubPlayers,
      clubStats,
    });
  } catch (error) {
    console.error("[getPlayersDataset]", error.message);

    return res.status(500).json({
      error: "Error al obtener dataset de jugadores",
    });
  }
};
