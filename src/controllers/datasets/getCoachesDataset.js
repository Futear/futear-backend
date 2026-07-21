import Coach from "../../models/Coach.js";
import Club from "../../models/Club.js";
import { getTTLForPeriod } from "../../utils/periodHelpers.js";

export const getCoachesDataset = async (req, res) => {
  try {
    const { context, entityId } = req.query;

    if (context !== "club" || !entityId) {
      return res.status(400).json({
        error: "Este endpoint requiere context=club y entityId",
      });
    }

    /* =========================
       🔎 COACHES
    ========================= */

    const coaches = await Coach.find(
      { "careerHistory.clubId": entityId },
      {
        fullName: 1,
        shortName: 1,
        profileImage: 1,
        nationalities: 1,
        careerHistory: 1,
      },
    ).lean();

    /* =========================
       🧠 CLUB IDS (UNIFICADO)
    ========================= */

    const allClubIds = new Set();

    for (const c of coaches) {
      for (const ch of c.careerHistory || []) {
        if (ch.clubId) {
          allClubIds.add(ch.clubId.toString());
        }
      }
    }

    /* =========================
       🏟️ CLUB MAP (CON LEAGUE)
    ========================= */

    const clubs = await Club.find(
      { _id: { $in: Array.from(allClubIds) } },
      { leagueId: 1 },
    ).lean();

    const clubMap = new Map(clubs.map((c) => [c._id.toString(), c]));

    /* =========================
       🔄 NORMALIZE
    ========================= */

    const normalized = [];
    const clubCoaches = {};

    clubCoaches[entityId] = [];

    for (const c of coaches) {
      const coachId = c._id.toString();

      const clubsSet = new Set();
      const leaguesSet = new Set();

      for (const ch of c.careerHistory || []) {
        if (!ch.clubId) continue;

        const clubId = ch.clubId.toString();
        clubsSet.add(clubId);

        const club = clubMap.get(clubId);

        if (club?.leagueId) {
          leaguesSet.add(club.leagueId.toString());
        }
      }

      normalized.push({
        _id: coachId,
        fullName: c.fullName,
        shortName: c.shortName,
        profileImage: c.profileImage,
        nationalities: c.nationalities,

        // 🔥 IGUAL QUE PLAYERS
        clubs: Array.from(clubsSet),
        leagues: Array.from(leaguesSet),
      });

      clubCoaches[entityId].push(coachId);
    }

    /* =========================
       ⚡ CACHE
    ========================= */

    const ttl = getTTLForPeriod("weekly");

    res.setHeader(
      "Cache-Control",
      `public, max-age=${ttl}, stale-while-revalidate=86400`,
    );

    return res.json({
      version: 3, // 🔥 subimos versión
      updatedAt: Date.now(),
      coaches: normalized,
      clubCoaches,
    });
  } catch (error) {
    console.error("[getCoachesDataset]", error.message);

    return res.status(500).json({
      error: "Error al obtener dataset de coaches",
    });
  }
};
