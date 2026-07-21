import mongoose from "mongoose";

import GameContent from "../models/GameContent.js";

import { generateGameContent } from "../services/gameContent/generateGameContent.js";

import { hydrateGameContent } from "../services/gameContent/hydrators/index.js";

import { selectContentByDay } from "../services/gameContent/selectContentByDay.js";

import { buildHydrationContext } from "../services/gameContent/hydration/buildHydrationContext.js";

async function resolveGeneratedContent({ gameType, context, scopeId }) {
  return generateGameContent({
    gameType,
    context,
    scopeId,
  });
}

export const resolveBatchGameContent = async (req, res) => {
  try {
    const { scopeId, context, games, day } = req.query;

    if (!context) {
      return res.status(400).json({
        error: "Missing context",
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

    if (context !== "global" && !scopeId) {
      return res.status(400).json({
        error: "Missing scopeId",
      });
    }

    let parsedGames = [];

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

    const objectScopeId =
      context === "global" ? null : new mongoose.Types.ObjectId(scopeId);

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

    const results = {};

    /* =====================================
       MANUAL CONTENTS (1 QUERY 🔥)
    ===================================== */

    if (manualGames.length) {
      const manualTypes = [...new Set(manualGames.map((g) => g.gameType))];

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

      const grouped = {};

      for (const content of contents) {
        if (!grouped[content.gameType]) {
          grouped[content.gameType] = [];
        }

        grouped[content.gameType].push(content);
      }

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

      const hydrationContext = await buildHydrationContext(selectedContents);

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

    /* =====================================
       GENERATED CONTENTS
    ===================================== */

    await Promise.all(
      generatedGames.map(async (game) => {
        const generated = await resolveGeneratedContent({
          gameType: game.gameType,
          context,
          scopeId,
        });

        if (!generated) {
          return;
        }

        const hydrated = await hydrateGameContent({
          gameType: game.gameType,
          content: generated,
          context,
          scopeId: objectScopeId,
        });

        if (!hydrated) {
          return;
        }

        results[game.gameType] = hydrated;
      }),
    );

    const version = day;

    res.set({
      ETag: `"${version}"`,
    });

    return res.json({
      version,
      data: results,
    });
  } catch (error) {
    console.error("[resolveBatchGameContent ERROR]", error.message);

    return res.status(500).json({
      error: "Internal server error",
    });
  }
};
