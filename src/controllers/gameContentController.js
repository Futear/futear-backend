import mongoose from "mongoose";

import GameContent from "../models/GameContent.js";

import { generateGameContent } from "../services/gameContent/generateGameContent.js";

import { hydrateGameContent } from "../services/gameContent/hydrators/index.js";

import {
  isCalendarDayKey,
  selectContentByDay,
} from "../services/gameContent/selectContentByDay.js";

import { buildHydrationContext } from "../services/gameContent/hydration/buildHydrationContext.js";

import { randomUUID } from "node:crypto";

import {
  buildDailyContentIdentity,
} from "../services/gameContent/daily/identity.js";

import {
  DEFAULT_POLL_MS,
  DEFAULT_WAIT_TOTAL_MS,
  resolveDailyGeneratedContent,
} from "../services/gameContent/daily/resolveDailyGeneratedContent.js";

import {
  getDailyContentStore,
} from "../services/gameContent/daily/dailyContentStore.js";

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
   GENERATED CONTENT — GENERACION SERVIBLE (UNA VEZ POR CLAIM)
   =========================================================

   Ejecutada SOLO por el propietario de la reserva diaria.
   Devuelve el contenido POST-hidratacion (version final
   servible): es exactamente el objeto que se persiste en
   GameContentDay y que se devolvera identico a todos los
   requests del dia.
========================================================= */

async function generateServableDailyContent({
  gameType,
  context,
  scopeId,
  entityId,
  hydrationScopeId,
}) {
  const generated = await resolveGeneratedContent({
    gameType,
    context,
    scopeId,
    entityId,
  });

  if (!generated) {
    console.warn("[GameContent] Generador sin resultado", {
      gameType,
    });

    return null;
  }

  const generatedHydrationContext = await buildHydrationContext(
    [generated],
    {
      context,
      scopeId: hydrationScopeId,
    },
  );

  const hydrated = await hydrateGameContent({
    gameType,
    content: generated,
    context,
    scopeId: hydrationScopeId,
    hydrationContext: generatedHydrationContext,
  });

  return hydrated || null;
}

/* =========================================================
   TIMING DE ESPERA (env opcional, solo pruebas/ops)
   =========================================================

   WAIT_TOTAL_MS esperando snapshot definitivo. TODO menor
   que el timeout de ~8s del content-cache-worker para que
   el request responda honestamente (503 u omito) en vez de
   cortarse a ciegas.
========================================================= */

function getDailyContentTiming() {
  const envWait = Number.parseInt(
    process.env.DAILY_CONTENT_WAIT_TOTAL_MS ?? "",
    10,
  );

  const envPoll = Number.parseInt(
    process.env.DAILY_CONTENT_POLL_MS ?? "",
    10,
  );

  return {
    waitTotalMs: Number.isFinite(envWait) && envWait > 0
      ? envWait
      : DEFAULT_WAIT_TOTAL_MS,
    pollMs: Number.isFinite(envPoll) && envPoll > 0 ? envPoll : DEFAULT_POLL_MS,
  };
}

/* =========================================================
   CLASIFICACION DE JUEGOS GENERADOS EN RECUPERACION
   =========================================================

   Distingue (para la completitud del batch):

     - pending / failed : transitorio recuperable. El
       snapshot definitivo llegara (owner vigente o robo de
       reserva en el proximo request) -> NO guardar como
       batch exitoso.
     - Sin documento    : sin generacion en curso conocida
       (generador inexistente, generador null, abandono o
       carrera en recuperacion). NO implica opcionalidad:
       el gate responde error no cacheable (500). Esta
       clasificacion es INFORMATIVA y jamas habilita un
       HTTP 200 con juegos generated ausentes.
========================================================= */

export async function findRecoveringDailyGames({
  store,
  identitiesByGameType,
  missingTypes,
}) {
  const recoveringGames = [];

  for (const gameType of missingTypes) {
    const identity = identitiesByGameType?.[gameType];

    if (!identity) {
      continue;
    }

    const doc = await store.getByIdentity(identity);

    if (doc && (doc.status === "pending" || doc.status === "failed")) {
      recoveringGames.push(gameType);
    }
  }

  return recoveringGames;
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
       Persistencia diaria: UNA sola generacion logica por
       (context, scopeId, entityId, gameType, day). El snapshot
       definitivo vive en GameContentDay y TODOS los requests
       (locales, otras regiones, localStorage limpio, batch
       parcial o completo) reciben exactamente el mismo
       documento. Cada juego captura su propio error para que
       el fallo de uno no cancele el procesamiento de los demas.
    ===================================================== */

    const dailyStore = getDailyContentStore();

    const identitiesByGameType = {};

    await Promise.all(
      generatedGames.map(async (game) => {
        const { gameType } = game;

        const gameStartedAt = Date.now();

        try {
          console.log("[GameContent] Iniciando generacion", {
            gameType,
            context,
            scopeId,
            day,
          });

          /* ===============================================
             IDENTIDAD DIARIA + GENERACION COORDINADA
          =============================================== */

          const identity = buildDailyContentIdentity({
            context,
            gameType,
            scopeId: context === "global" ? null : objectScopeId,
            entityId: context === "global" ? null : objectEntityId,
            day,
          });

          if (!identity) {
            console.warn("[GameContent] Identidad diaria invalida", {
              gameType,
              context,
              scopeId,
              day,
            });

            return;
          }

          identitiesByGameType[gameType] = identity;

          const content = await resolveDailyGeneratedContent({
            store: dailyStore,
            identity,
            owner: `${process.pid ?? 0}:${randomUUID()}`,
            generate: () =>
              generateServableDailyContent({
                gameType,
                context,
                scopeId,
                entityId: objectEntityId,
                hydrationScopeId: objectScopeId,
              }),
            ...getDailyContentTiming(),
          });

          if (!content) {
            /* Juego OMITIDO en esta respuesta (nunca contenido
               propio aleatorio). El generador sigue dentro de
               su reserva y publica el snapshot; los proximos
               requests lo serviran desde GameContentDay. */
            console.warn("[GameContent] Juego sin snapshot definitivo", {
              gameType,
              totalDurationMs: Date.now() - gameStartedAt,
            });

            return;
          }

          results[gameType] = content;

          console.log("[GameContent] Juego listo para responder", {
            gameType,
            totalDurationMs: Date.now() - gameStartedAt,
          });
        } catch (error) {
          console.error("[GameContent] Fallo un juego generado", {
            gameType,
            message: error?.message,
            stack: error?.stack,
            totalDurationMs: Date.now() - gameStartedAt,
          });
        }
      }),
    );

    /* =====================================================
       COMPLETITUD DEL BATCH GENERADO (NINGUN EXITO PARCIAL)
       =====================================================

       El Worker de Cloudflare cachea respuestas origin.ok
       (HTTP 200). Un 200 con un juego generated OMITIDO
       quedaria cacheado como LA version definitiva del dia
       (localStorage incluido).

       REGLA DEFINITIVA: HTTP 200 solo con un snapshot
       definitivo para CADA juego generated solicitado. Si
       falta uno, se responde error NO cacheable:

         - pending / failed (documento en GameContentDay):
           503 transitorio. La generacion esta en curso o es
           reintente del proximo request (failed se borra y
           se vuelve a generar).

         - Sin documento (generador inexistente, generador
           null, abandono, carrera en recuperacion): 500. NO
           se deduce opcionalidad de la ausencia del
           documento: sin config explicita que declare
           opcional un generated, es OBLIGATORIO.

       findRecoveringDailyGames SOLO clasifica/informa la
       causa: NUNCA habilita un HTTP 200 incompleto.

       Ambos errores van con Cache-Control: no-store y sin
       ETag: origin.ok = false -> el Worker no los cachea,
       el frontend no guarda contenido y reintenta.
    ===================================================== */

    const missingGeneratedTypes = generatedGames
      .map((game) => game.gameType)
      .filter((gameType) => !(gameType in results));

    if (missingGeneratedTypes.length) {
      /* Clasificacion INFORMATIVA de la causa (no habilita
         exito parcial). */
      const recoveringGames = await findRecoveringDailyGames({
        store: dailyStore,
        identitiesByGameType,
        missingTypes: missingGeneratedTypes,
      });

      const unresolvedGames = missingGeneratedTypes.filter(
        (gameType) => !recoveringGames.includes(gameType),
      );

      const generationInProgress = recoveringGames.length > 0;

      console.warn(
        "[GameContent] Batch generado incompleto -> error no cacheable",
        {
          context,
          day,
          missingGames: missingGeneratedTypes,
          generationInProgress,
        },
      );

      res.set({
        "Cache-Control": "no-store",
      });

      /* 503: snapshot en camino (pending/failed reintentable).
         500: sin generacion en curso conocida para esta
         clave; el proximo request reintenta. */
      return res
        .status(generationInProgress ? 503 : 500)
        .json({
          error: generationInProgress
            ? "Daily generated content is temporarily unavailable (generation in progress): retry shortly"
            : "Daily generated content could not be produced for all requested games",
          context,
          day,
          ...(generationInProgress
            ? { pendingGames: recoveringGames }
            : { missingGames: missingGeneratedTypes }),
        });
    }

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
