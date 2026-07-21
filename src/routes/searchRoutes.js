import express from "express";
import Player from "../models/Player.js";

const router = express.Router();

/* ================= NORMALIZE ================= */

function normalize(text) {
  return (text || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim();
}

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/* ================= SEARCH ================= */

router.get("/search", async (req, res) => {
  let { q } = req.query;

  if (!q || q.length < 2) {
    return res.json([]);
  }

  q = normalize(q);

  try {
    const escaped = escapeRegex(q);

    const players = await Player.find({
      searchName: {
        $regex: escaped,
        $options: "i",
      },
    })
      .select(
        "_id shortName fullName profileImage positions popularity searchName",
      )
      .limit(50)
      .lean();

    const ranked = players
      .map((player) => {
        const name = player.searchName || "";

        let score = 0;

        /* EXACT MATCH */
        if (name === q) {
          score += 100000;
        } else if (normalize(player.shortName || "") === q) {
          /* SHORTNAME EXACT */
          score += 50000;
        } else if (name.startsWith(q)) {
          /* STARTS WITH */
          score += 10000;
        } else if (
          /* WORD START */
          new RegExp(`\\b${escaped}`).test(name)
        ) {
          score += 5000;
        } else {
          /* CONTAINS */
          score += 1000;
        }

        score += player.popularity || 0;

        return {
          ...player,
          score,
        };
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, 10);

    return res.json(
      ranked.map((player) => ({
        _id: player._id,
        shortName: player.shortName || player.fullName,
        profileImage: player.profileImage,
        positions: player.positions,
      })),
    );
  } catch (err) {
    if (process.env.DEBUG_LOGS === "true") {
      console.error("[SEARCH ERROR]", err.message);
    }

    return res.status(500).json([]);
  }
});

export default router;
