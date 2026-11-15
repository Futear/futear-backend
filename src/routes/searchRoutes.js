import express from "express";

import Player from "../models/Player.js";

const router = express.Router();

/* =========================================================
   NORMALIZE
========================================================= */

function normalize(text) {
  return String(text || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s]/g, "")
    .trim();
}

/* =========================================================
   ESCAPE REGEX
========================================================= */

function escapeRegex(str) {
  return String(str || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/* =========================================================
   SEARCH SCORE
========================================================= */

function getMatchScore(shortName, query) {
  const name = normalize(shortName);
  const q = normalize(query);

  if (!name || !q) {
    return 0;
  }

  /* =======================================================
     EXACT
     Ej:
     query = "rodri"
     name  = "rodri"
  ======================================================= */

  if (name === q) {
    return 1_000_000;
  }

  /* =======================================================
     STARTS WITH
     Ej:
     "rodrigo" con "rodri"
  ======================================================= */

  if (name.startsWith(q)) {
    return 100_000;
  }

  /* =======================================================
     WORD STARTS WITH
     Ej:
     "marcelo rodriguez" con "rodri"
  ======================================================= */

  if (name.split(/\s+/).some((word) => word.startsWith(q))) {
    return 50_000;
  }

  /* =======================================================
     CONTAINS
  ======================================================= */

  if (name.includes(q)) {
    return 10_000;
  }

  return 0;
}

/* =========================================================
   SEARCH
========================================================= */

router.get("/search", async (req, res) => {
  let { q } = req.query;

  if (!q || String(q).trim().length < 2) {
    return res.json([]);
  }

  q = normalize(q);

  if (!q) {
    return res.json([]);
  }

  try {
    const escaped = escapeRegex(q);

    /* =====================================================
       1. EXACT SHORT NAME

       Esta búsqueda es independiente de searchName.

       Si existe:

         shortName: "Rodri"

       y buscamos:

         "rodri"

       lo encontramos aunque searchName esté mal,
       vacío o generado incorrectamente.
    ===================================================== */

    const exactPlayers = await Player.find({
      shortName: {
        $regex: `^${escaped}$`,
        $options: "i",
      },
    })
      .select("_id shortName profileImage positions popularity searchName")
      .limit(20)
      .lean();

    /* =====================================================
       2. PARTIAL SEARCH

       searchName sigue sirviendo para encontrar:

         Rodrigo
         Rodrigo Hernández
         Rodríguez
         etc.

       Pero esta búsqueda NO es la única fuente.
    ===================================================== */

    const partialPlayers = await Player.find({
      searchName: {
        $regex: escaped,
        $options: "i",
      },
    })
      .select("_id shortName profileImage positions popularity searchName")
      .limit(100)
      .lean();

    /* =====================================================
       3. MERGE + REMOVE DUPLICATES

       El mismo jugador puede aparecer en exactPlayers
       y partialPlayers.

       Lo dejamos una sola vez.
    ===================================================== */

    const playersMap = new Map();

    for (const player of exactPlayers) {
      playersMap.set(String(player._id), player);
    }

    for (const player of partialPlayers) {
      if (!playersMap.has(String(player._id))) {
        playersMap.set(String(player._id), player);
      }
    }

    const players = Array.from(playersMap.values());

    /* =====================================================
       4. RANK
    ===================================================== */

    const ranked = players
      .map((player) => {
        const shortName = normalize(player.shortName);

        if (!shortName) {
          return null;
        }

        const matchScore = getMatchScore(shortName, q);

        if (matchScore <= 0) {
          return null;
        }

        /*
         * Popularity es solamente secundaria.
         *
         * EXACT = 1.000.000
         * STARTS WITH = 100.000
         * WORD STARTS WITH = 50.000
         * CONTAINS = 10.000
         */

        const popularity = Number(player.popularity) || 0;

        return {
          ...player,
          score: matchScore + popularity,
        };
      })
      .filter(Boolean)
      .sort((a, b) => {
        /* -----------------------------------------------
           Primero score
        ------------------------------------------------ */

        if (b.score !== a.score) {
          return b.score - a.score;
        }

        /* -----------------------------------------------
           En empate, shortName alfabéticamente
        ------------------------------------------------ */

        return normalize(a.shortName).localeCompare(normalize(b.shortName));
      })
      .slice(0, 10);

    /* =====================================================
       5. RESPONSE
    ===================================================== */

    return res.json(
      ranked.map((player) => ({
        _id: player._id,
        shortName: player.shortName,
        profileImage: player.profileImage,
        positions: player.positions,
        popularity: Number(player.popularity) || 0,
      })),
    );
  } catch (err) {
    if (process.env.DEBUG_LOGS === "true") {
      console.error("[SEARCH ERROR]", err);
    }

    return res.status(500).json([]);
  }
});

/* =========================================================
   SHARED SEARCH HELPERS

   Exportados para que otros buscadores (p. ej. el de
   entrenadores) usen EXACTAMENTE la misma normalizacion,
   escaping de regex y scoring — sin duplicar logica ni
   refactorizar este buscador.
========================================================= */

export { normalize, escapeRegex, getMatchScore };

export default router;
