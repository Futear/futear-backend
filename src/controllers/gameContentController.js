import mongoose from "mongoose";

import GameContent from "../models/GameContent.js";

import { generateGameContent } from "../services/gameContent/generateGameContent.js";

import { hydrateGameContent } from "../services/gameContent/hydrators/index.js";

import {
  isCalendarDayKey,
  selectContentByDay,
} from "../services/gameContent/selectContentByDay.js";

import {
  isDayKeyWithinAllowedWindow,
  resolveDayWindowFromEnv,
} from "../services/gameContent/daily/dayWindow.js";

import { buildHydrationContext } from "../services/gameContent/hydration/buildHydrationContext.js";

import {
  buildManualCacheKey,
  resolveManualBatch,
} from "../services/gameContent/manual/manualContentCache.js";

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

import {
  createShortRequestId,
  elapsedMs,
  now,
} from "../services/gameContent/diagnostics/timing.js";

/* =========================================================
   BATCH GUARDS
========================================================= */

/* Logs informativos del batch (estado normal) solo con
   DEBUG_LOGS. Los warns de anomalias (503, snapshot sin
   definir, identidad invalida) y TODOS los console.error
   siguen siendo incondicionales: diagnostico sin ruido. */
const DEBUG_LOGS = process.env.DEBUG_LOGS === "true";

/* Maximo de entradas por batch. Los scopes reales envian:
   Global 16 (8 generated + 8 manuales), FutCuervo 8,
   FutMundial 8. 32 = doble del maximo real: margen para
   pools rotativos sin abrir la puerta a claves arbitrarias
   (cada entrada nueva bypassa la cache del Worker). */
const MAX_BATCH_GAMES = 32;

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

/* Genera y hidrata UN juego. `metrics` (opcional) recolecta
   las duraciones internas SIN alterar el resultado: el valor
   devuelto es exactamente el mismo que antes de la
   instrumentacion. */
async function generateServableDailyContent({
  gameType,
  context,
  scopeId,
  entityId,
  hydrationScopeId,
  metrics = null,
}) {
  const generatorStartedAt = now();

  const generated = await resolveGeneratedContent({
    gameType,
    context,
    scopeId,
    entityId,
  });

  if (metrics) {
    metrics.generatorMs = elapsedMs(generatorStartedAt);
  }

  if (!generated) {
    console.warn("[GameContent] Generador sin resultado", {
      gameType,
    });

    return null;
  }

  const hydrationContextStartedAt = now();

  const generatedHydrationContext = await buildHydrationContext(
    [generated],
    {
      context,
      scopeId: hydrationScopeId,
    },
  );

  if (metrics) {
    metrics.hydrationContextMs = elapsedMs(hydrationContextStartedAt);
  }

  const hydrateStartedAt = now();

  const hydrated = await hydrateGameContent({
    gameType,
    content: generated,
    context,
    scopeId: hydrationScopeId,
    hydrationContext: generatedHydrationContext,
  });

  if (metrics) {
    metrics.hydrateMs = elapsedMs(hydrateStartedAt);
  }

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

  /* Identificador de diagnostico de ESTA solicitud batch:
     correlaciona todos sus logs (incluido el par observado
     504 -> 200, que son DOS solicitudes con DOS ids). */
  const requestId = createShortRequestId();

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

    /* =====================================================
       VENTANA DE DIAS PERMITIDA

       Proteccion contra enumeracion de fechas: fuera de la
       ventana NO se consulta, genera ni persiste nada
       (HTTP 400 inmediato, antes del parse de games y de
       cualquier operacion de MongoDB).

       Default: hoy - 1 .. hoy + 2 dias CIVILES en
       America/Argentina/Buenos_Aires — cubre el localDay de
       cualquier visitante, el cambio de dia (tolerancia de
       1 dia atrasado) y el pre-warm (que prepara el dia
       siguiente). Ampliable SOLO por env del operador
       (CONTENT_DAY_WINDOW_*_DAYS), p. ej. en tests. NO es
       un bypass HTTP.
    ===================================================== */

    if (
      !isDayKeyWithinAllowedWindow(
        day,
        Date.now(),
        resolveDayWindowFromEnv(),
      )
    ) {
      return res.status(400).json({
        error: "Day outside allowed window",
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
       LIMITES DEL BATCH

       - Vacio: clave de cache inutil y ningun caller real
         lo envia (los callers abortan si no hay juegos).
       - Cap: las entradas forman parte de la clave de cache
         del Content Worker; sin cap, cada batch nuevo de
         longitud creciente es un MISS garantizado.
       - Entradas malformadas: SE PRESERVA el comportamiento
         actual (se ignoran con continue, no se rechaza el
         batch).
       - Duplicados de gameType: SE PRESERVA el
         comportamiento actual (misma identidad diaria y
         misma clave -> sin escrituras extra; ningun caller
         los envia, pero no dependen de ellos).
    ===================================================== */

    if (parsedGames.length === 0) {
      return res.status(400).json({
        error: "Games must not be empty",
      });
    }

    if (parsedGames.length > MAX_BATCH_GAMES) {
      return res.status(400).json({
        error: "Too many games",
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

    if (DEBUG_LOGS) console.log("[GameContent] Batch iniciado", {
      requestId,
      context,
      day,
      manualGames: manualGames.length,
      generatedGames: generatedGames.length,
    });

    /* =====================================================
       MANUAL CONTENTS
       1 QUERY
    ===================================================== */

    /* Fase manual: métricas por etapa (solo lectura del
       reloj; no alteran consultas ni resultados). Las etapas
       son secuenciales entre sí; la hidratación corre en
       Promise.all y su métrica es el tiempo real del bloque
       completo, no la suma de los juegos individuales. */
    const manualStartedAt = now();

    let manualFindMs = 0;
    let manualSelectionMs = 0;
    let manualHydrationContextMs = 0;
    let manualHydrateMs = 0;
    let manualDocsFound = 0;
    let manualVariantsSelected = 0;
    let manualGamesReturned = 0;

    /* A-O1: estado de cache de ESTA peticion (solo con
       juegos manuales en el request):
       - "miss": esta peticion ejecuto la fase manual.
       - "hit": reutilizo una entrada ya resuelta (0
         trabajo de find/seleccion/contexto/hidratacion).
       - "shared": espero la promesa in-flight de otra
         peticion con la misma clave; manualTotalMs
         incluye esa espera real. */
    let manualCacheStatus = "miss";
    let manualCacheAgeMs = null;

    if (manualGames.length) {
      const manualTypes = [
        ...new Set(manualGames.map((game) => game.gameType)),
      ];

      /* =================================================
         CLAVE DE CACHE (A-O1)

         context + scopeId (ObjectId o null; el entityId es
         un identificador DISTINTO del frontend y NO afecta
         la salida manual — supuesto verificado por tests) +
         day (rotacion diaria) + subset de tipos ordenado.
      ================================================= */

      const manualCacheKey = buildManualCacheKey({
        context,
        scopeId: objectScopeId,
        day,
        manualTypes,
      });

      /* =================================================
         FASE MANUAL COMPLETA

         Encapsulada para poder compartirla con peticiones
         simultaneas de la misma clave (in-flight). Sin
         cache, ejecuta EXACTAMENTE el mismo trabajo que
         antes: mismo find, mismo filtro, mismo sort, misma
         seleccion, mismo contexto, misma hidratacion.
         Escribe SUS metricas de etapa en las lets del scope
         exterior y devuelve resultados + contadores.
      ================================================= */

      const runManualPhase = async () => {
        const manualFindStartedAt = now();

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

        manualFindMs = elapsedMs(manualFindStartedAt);
        manualDocsFound = contents.length;

        /* ===============================================
           GROUP BY GAME TYPE
        =============================================== */

        const manualSelectionStartedAt = now();

        const grouped = {};

        for (const content of contents) {
          if (!grouped[content.gameType]) {
            grouped[content.gameType] = [];
          }

          grouped[content.gameType].push(content);
        }

        /* ===============================================
           SELECT CONTENT BY DAY
        =============================================== */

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

        manualSelectionMs = elapsedMs(manualSelectionStartedAt);

        /* ===============================================
           BUILD HYDRATION CONTEXT
        =============================================== */

        const manualHydrationContextStartedAt = now();

        const hydrationContext = await buildHydrationContext(selectedContents, {
          context,
          scopeId: objectScopeId,
        });

        manualHydrationContextMs = elapsedMs(manualHydrationContextStartedAt);

        /* ===============================================
           HYDRATE
        =============================================== */

        const manualHydrateStartedAt = now();

        /* Resultados PROPIOS de esta ejecucion: cada request
           copia hacia su `results` sin compartir referencias
           con otros requests ni con el cache. */
        const manualResults = {};
        let manualPhaseGamesReturned = 0;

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
              manualResults[selected.gameType] = hydrated;
              manualPhaseGamesReturned += 1;
            }
          }),
        );

        manualHydrateMs = elapsedMs(manualHydrateStartedAt);

        /* Solo es cacheable la fase COMPLETA: todo tipo
           solicitado seleccionado y todos los hydrators
           resolvieron. Respuestas incompletas NUNCA se
           guardan: el siguiente request reintenta el flujo
           completo (comportamiento actual preservado). */
        const complete =
          selectedContents.length === manualTypes.length &&
          manualPhaseGamesReturned === selectedContents.length;

        return {
          results: manualResults,
          variantsSelected: selectedContents.length,
          gamesReturned: manualPhaseGamesReturned,
          complete,
        };
      };

      /* =================================================
         RESOLVER: hit / shared / miss

         Cada request recibe una COPIA fresca de los
         resultados (JSON-equivalente a recalcularlos) y
         conserva su propio requestId, log y respuesta.
      ================================================= */

      const manualBatch = await resolveManualBatch({
        key: manualCacheKey,
        run: runManualPhase,
      });

      manualCacheStatus = manualBatch.status;
      manualCacheAgeMs = manualBatch.ageMs;
      manualVariantsSelected = manualBatch.variantsSelected;
      manualGamesReturned = manualBatch.gamesReturned;

      for (const [gameType, value] of Object.entries(manualBatch.results)) {
        results[gameType] = value;
      }
    }

    if (DEBUG_LOGS) console.log("[GameContent] Contenidos manuales procesados", {
      requestId,
      count: manualGames.length,
      durationMs: elapsedMs(manualStartedAt),

      /* Métricas por etapa: find, selección diaria, contexto de
         hidratación e hidratación (tiempo real del bloque
         concurrente). manualTotalMs cubre la fase completa. */
      manualTotalMs: elapsedMs(manualStartedAt),
      manualFindMs,
      manualSelectionMs,
      manualHydrationContextMs,
      manualHydrateMs,
      manualDocsFound,
      manualVariantsSelected,
      manualGamesReturned,

      /* Estado de cache de ESTA peticion. En hit se agrega
         la edad de la entrada; en miss/shared el campo se
         omite. Con cero juegos manuales el cache no
         interviene y el log queda identico al anterior. */
      ...(manualGames.length > 0
        ? {
            manualCacheStatus,
            ...(manualCacheAgeMs === null
              ? {}
              : {
                  manualCacheAgeMs: Math.max(
                    0,
                    Math.round(manualCacheAgeMs),
                  ),
                }),
          }
        : {}),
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

    /* Fase generated completa (resolucion diaria de TODOS los
       juegos en paralelo, igual que antes). */
    const generatedPhaseStartedAt = now();

    /* Contadores de origen por request: distingue el snapshot
       RECUPERADO de GameContentDay del GENERADO en esta
       corrida (el generador solo se invoca si este proceso
       gana o roba la reserva). */
    const generatedSourceCounts = { generated: 0, persisted: 0 };

    await Promise.all(
      generatedGames.map(async (game) => {
        const { gameType } = game;

        const gameStartedAt = Date.now();

        try {
          if (DEBUG_LOGS) console.log("[GameContent] Iniciando generacion", {
            requestId,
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
              requestId,
              gameType,
              context,
              scopeId,
              day,
            });

            return;
          }

          identitiesByGameType[gameType] = identity;

          /* Detecta si el snapshot salio de la generacion de
             ESTE proceso o de GameContentDay. */
          const freshGeneration = { invoked: false };

          const content = await resolveDailyGeneratedContent({
            store: dailyStore,
            identity,
            owner: `${process.pid ?? 0}:${randomUUID()}`,
            /* El callback `generate` SOLO se ejecuta si este
               proceso termina generando (reserva ganada,
               robada o recuperada). Se instrumenta SIN cambiar
               el contrato: mismos argumentos, mismo resultado. */
            generate: async () => {
              freshGeneration.invoked = true;

              const generateStartedAt = now();
              const gameMetrics = {};

              try {
                return await generateServableDailyContent({
                  gameType,
                  context,
                  scopeId,
                  entityId: objectEntityId,
                  hydrationScopeId: objectScopeId,
                  metrics: gameMetrics,
                });
              } finally {
                freshGeneration.generateMs = elapsedMs(generateStartedAt);
                freshGeneration.generatorMs = gameMetrics.generatorMs ?? null;
                freshGeneration.hydrationContextMs =
                  gameMetrics.hydrationContextMs ?? null;
                freshGeneration.hydrateMs = gameMetrics.hydrateMs ?? null;
              }
            },
            ...getDailyContentTiming(),
          });

          if (!content) {
            /* Juego OMITIDO en esta respuesta (nunca contenido
               propio aleatorio). El generador sigue dentro de
               su reserva y publica el snapshot; los proximos
               requests lo serviran desde GameContentDay. */
            console.warn("[GameContent] Juego sin snapshot definitivo", {
              requestId,
              gameType,
              snapshotSource: freshGeneration.invoked
                ? "generated"
                : "persisted",
              totalDurationMs: Date.now() - gameStartedAt,
            });

            return;
          }

          results[gameType] = content;

          const snapshotSource = freshGeneration.invoked
            ? "generated"
            : "persisted";

          generatedSourceCounts[snapshotSource] += 1;

          if (DEBUG_LOGS) console.log("[GameContent] Juego listo para responder", {
            requestId,
            gameType,
            snapshotSource,
            totalDurationMs: Date.now() - gameStartedAt,
            /* Presencia del generador/hidratacion SOLO en la
               corrida fresca (persistido: null). No confundir
               la lectura del snapshot persistido con el tiempo
               real del generador. */
            generateMs: freshGeneration.invoked
              ? freshGeneration.generateMs
              : null,
            generatorMs: freshGeneration.invoked
              ? freshGeneration.generatorMs
              : null,
            hydrationContextMs: freshGeneration.invoked
              ? freshGeneration.hydrationContextMs
              : null,
            hydrateMs: freshGeneration.invoked
              ? freshGeneration.hydrateMs
              : null,
          });
        } catch (error) {
          console.error("[GameContent] Fallo un juego generado", {
            requestId,
            gameType,
            message: error?.message,
            stack: error?.stack,
            totalDurationMs: Date.now() - gameStartedAt,
          });
        }
      }),
    );

    if (DEBUG_LOGS) console.log("[GameContent] Fase generated resuelta", {
      requestId,
      generatedRequested: generatedGames.length,
      sources: generatedSourceCounts,
      phaseDurationMs: elapsedMs(generatedPhaseStartedAt),
    });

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
          requestId,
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

    if (DEBUG_LOGS) console.log("[GameContent] Batch listo", {
      requestId,
      context,
      day,
      requestedGames: parsedGames.length,
      returnedGames: Object.keys(results).length,
      manualGames: manualGames.length,
      generatedGames: generatedGames.length,
      generatedSources: generatedSourceCounts,
      gameTypes: Object.keys(results),
      totalDurationMs: Date.now() - requestStartedAt,
    });

    return res.json({
      version,
      data: results,
    });
  } catch (error) {
    console.error("[resolveBatchGameContent ERROR]", {
      requestId,
      message: error?.message,
      stack: error?.stack,
      totalDurationMs: Date.now() - requestStartedAt,
    });

    return res.status(500).json({
      error: "Internal server error",
    });
  }
};
