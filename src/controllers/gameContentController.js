import mongoose from "mongoose";

import GameContent from "../models/GameContent.js";

import { generateGameContent } from "../services/gameContent/generateGameContent.js";

import { hydrateGameContent } from "../services/gameContent/hydrators/index.js";

import {
  isCalendarDayKey,
  selectContentByDay,
} from "../services/gameContent/selectContentByDay.js";

import { buildHydrationContext } from "../services/gameContent/hydration/buildHydrationContext.js";

/* =========================================================
   GENERATED CONTENT
========================================================= */

async function resolveGeneratedContent({
  gameType,
  context,
  scopeId,
  entityId,
}) {
  return generateGameContent({
    gameType,
    context,
    scopeId,
    entityId,
  });
}

/* =========================================================
   BATCH GAME CONTENT
========================================================= */

export const resolveBatchGameContent = async (req, res) => {
  const requestStartedAt = Date.now();

  try {
    const { scopeId, entityId, context, games, day } = req.query;

    /* =====================================================
       VALIDATION
    ===================================================== */

    if (!context) {
      return res.status(400).json({
        error: "Missing context",
      });
    }

    if (!["global", "club", "competition"].includes(context)) {
      return res.status(400).json({
        error: "Invalid context",
      });
    }

    if (!games) {
      return res.status(400).json({
        error: "Missing games",
      });
    }

    if (!day) {
      return res.status(400).json({
        error: "Missing day",
      });
    }

    /*
     * dayKey del cliente (YYYY-MM-DD):
     *   - valida formato estricto,
     *   - comprueba existencia real del dia calendario
     *     (feb no-bisiesto, dias 30/31, etc.) -> HTTP 400.
     */
    if (!isCalendarDayKey(day)) {
      return res.status(400).json({
        error: "Invalid day",
      });
    }

    if (context !== "global" && !scopeId) {
      return res.status(400).json({
        error: "Missing scopeId",
      });
    }

    /* =====================================================
       PARSE GAMES
    ===================================================== */

    let parsedGames;

    try {
      parsedGames = JSON.parse(games);
    } catch {
      return res.status(400).json({
        error: "Invalid games payload",
      });
    }

    if (!Array.isArray(parsedGames)) {
      return res.status(400).json({
        error: "Games must be an array",
      });
    }

    /* =====================================================
       SCOPE ID
    ===================================================== */

    let objectScopeId = null;

    if (context !== "global") {
      if (!mongoose.Types.ObjectId.isValid(scopeId)) {
        return res.status(400).json({
          error: "Invalid scopeId",
        });
      }

      objectScopeId = new mongoose.Types.ObjectId(scopeId);
    }

    /* =====================================================
       ENTITY ID

       El frontend conoce el entityId porque los scopes
       son configuraciones locales.
    ===================================================== */

    let objectEntityId = null;

    if (context !== "global" && entityId) {
      if (!mongoose.Types.ObjectId.isValid(entityId)) {
        return res.status(400).json({
          error: "Invalid entityId",
        });
      }

      objectEntityId = new mongoose.Types.ObjectId(entityId);
    }

    /* =====================================================
       SPLIT MANUAL / GENERATED
    ===================================================== */

    const manualGames = [];
    const generatedGames = [];

    for (const game of parsedGames) {
      const gameType = game?.gameType?.trim()?.toLowerCase();
      const source = game?.source || "manual";

      if (!gameType) {
        continue;
      }

      if (source === "generated") {
        generatedGames.push({
          gameType,
          source,
        });
      } else {
        manualGames.push({
          gameType,
          source,
        });
      }
    }

    /* =====================================================
       VALIDATE ENTITY FOR MORE OR LESS
    ===================================================== */

    const needsEntity = generatedGames.some((game) =>
      game.gameType.startsWith("more-or-less-"),
    );

    if (needsEntity && context !== "global" && !objectEntityId) {
      return res.status(400).json({
        error: "Missing entityId for More or Less",
      });
    }

    const results = {};

    /* =====================================================
       MANUAL CONTENTS
       1 QUERY
    ===================================================== */

    const manualStartedAt = Date.now();

    if (manualGames.length) {
      const manualTypes = [
        ...new Set(manualGames.map((game) => game.gameType)),
      ];

      const contents = await GameContent.find({
        context,
        scopeId: context === "global" ? null : objectScopeId,
        enabled: true,
        gameType: {
          $in: manualTypes,
        },
      })
        .sort({
          gameType: 1,
          order: 1,
        })
        .lean();

      /* ===================================================
         GROUP BY GAME TYPE
      =================================================== */

      const grouped = {};

      for (const content of contents) {
        if (!grouped[content.gameType]) {
          grouped[content.gameType] = [];
        }

        grouped[content.gameType].push(content);
      }

      /* ===================================================
         SELECT CONTENT BY DAY
      =================================================== */

      const selectedContents = [];

      for (const gameType of manualTypes) {
        const selected = selectContentByDay(grouped[gameType] || [], day);

        if (selected?.payload) {
          selectedContents.push({
            ...selected,
            gameType,
          });
        }
      }

      /* ===================================================
         BUILD HYDRATION CONTEXT
      =================================================== */

      const hydrationContext = await buildHydrationContext(selectedContents, {
        context,
        scopeId: objectScopeId,
      });

      /* ===================================================
         HYDRATE
      =================================================== */

      await Promise.all(
        selectedContents.map(async (selected) => {
          const hydrated = await hydrateGameContent({
            gameType: selected.gameType,
            content: selected.payload,
            context,
            scopeId: objectScopeId,
            hydrationContext,
          });

          if (hydrated) {
            results[selected.gameType] = hydrated;
          }
        }),
      );
    }

    console.log("[GameContent] Contenidos manuales procesados", {
      count: manualGames.length,
      durationMs: Date.now() - manualStartedAt,
    });

    /* =====================================================
       GENERATED CONTENTS
       Cada juego captura su propio error para que el fallo
       de uno no cancele el procesamiento de los demás.
    ===================================================== */

    await Promise.all(
      generatedGames.map(async (game) => {
        const { gameType } = game;

        const gameStartedAt = Date.now();
        let generationDurationMs = null;
        let hydrationDurationMs = null;

        try {
          console.log("[GameContent] Iniciando generación", {
            gameType,
            context,
            scopeId,
            day,
          });

          /* ===============================================
             GENERATE
          =============================================== */

          const generationStartedAt = Date.now();

          const generated = await resolveGeneratedContent({
            gameType,
            context,
            scopeId,
            entityId: objectEntityId,
          });

          generationDurationMs = Date.now() - generationStartedAt;

          console.log("[GameContent] Tiempo de generación", {
            gameType,
            durationMs: generationDurationMs,
          });

          if (!generated) {
            console.warn("[GameContent] Generador sin resultado", {
              gameType,
              totalDurationMs: Date.now() - gameStartedAt,
            });

            return;
          }

          console.log("[GameContent] Generación completada", {
            gameType,
            payloadKeys: Object.keys(generated.payload || {}),
            rows: generated.payload?.rows?.length,
            cols: generated.payload?.cols?.length,
            cells: Object.keys(generated.payload?.validPlayers || {}).length,
            durationMs: generationDurationMs,
          });

          /* ===============================================
             BUILD HYDRATION CONTEXT
          =============================================== */

          const hydrationStartedAt = Date.now();

          const generatedHydrationContext = await buildHydrationContext(
            [generated],
            {
              context,
              scopeId: objectScopeId,
            },
          );

          /* ===============================================
             HYDRATE
          =============================================== */

          const hydrated = await hydrateGameContent({
            gameType,
            content: generated,
            context,
            scopeId: objectScopeId,
            hydrationContext: generatedHydrationContext,
          });

          hydrationDurationMs = Date.now() - hydrationStartedAt;

          console.log("[GameContent] Tiempo de hidratación", {
            gameType,
            durationMs: hydrationDurationMs,
          });

          if (!hydrated) {
            console.warn("[GameContent] Hidratación sin resultado", {
              gameType,
              generationDurationMs,
              hydrationDurationMs,
              totalDurationMs: Date.now() - gameStartedAt,
            });

            return;
          }

          results[gameType] = hydrated;

          console.log("[GameContent] Juego listo para responder", {
            gameType,
            generationDurationMs,
            hydrationDurationMs,
            totalDurationMs: Date.now() - gameStartedAt,
          });
        } catch (error) {
          console.error("[GameContent] Falló un juego generado", {
            gameType,
            message: error?.message,
            stack: error?.stack,
            generationDurationMs,
            hydrationDurationMs,
            totalDurationMs: Date.now() - gameStartedAt,
          });
        }
      }),
    );

    /* =====================================================
       VERSION
    ===================================================== */

    const version = day;

    res.set({
      ETag: `"${version}"`,
    });

    /* =====================================================
       RESPONSE
    ===================================================== */

    console.log("[GameContent] Batch listo", {
      context,
      day,
      requestedGames: parsedGames.length,
      returnedGames: Object.keys(results).length,
      gameTypes: Object.keys(results),
      totalDurationMs: Date.now() - requestStartedAt,
    });

    return res.json({
      version,
      data: results,
    });
  } catch (error) {
    console.error("[resolveBatchGameContent ERROR]", {
      message: error?.message,
      stack: error?.stack,
      totalDurationMs: Date.now() - requestStartedAt,
    });

    return res.status(500).json({
      error: "Internal server error",
    });
  }
};
