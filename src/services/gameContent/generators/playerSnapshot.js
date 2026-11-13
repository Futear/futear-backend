/* =========================================================
   SNAPSHOT COMPARTIDO DE JUGADORES (S-O1)

   Bingo y Grid leen la MISMA coleccion Player entera en cada
   generacion fria (2 COLLSCAN concurrentes de ~10 mil
   documentos). Este modulo ejecuta UNA sola consulta y la
   comparte entre ambos generadores.

   CONTRATO: la consulta es EXACTAMENTE la de Grid
   (`Player.find({})` — TODOS los jugadores, sin filtro), con
   la UNION de las proyecciones de ambos generadores. Cada
   generador deriva su conjunto SIN alterar el resultado:

     - Grid:   usa el conjunto completo (igual que hoy).
     - Bingo:  filtra por imagen en Node con la MISMA
               funcion (hasProfileImage) que YA aplicaba
               sobre el resultado de su filtro Mongo. El
               filtro Mongo anterior es un SUPERCONJUNTO
               estricto del filtro de Node para todo
               documento posible, por lo que el conjunto
               final de candidatos es identico.

   Cache en memoria del proceso + promesa in-flight + TTL
   (patron de las cachés de snapshot de bingo/grid y de la
   caché manual A-O1). Liberacion in-flight SIEMPRE despues
   del store (try/finally): una consulta nueva nunca
   encuentra cache vacio sin ejecucion pendiente.
========================================================= */

import Player from "../../../models/Player.js";

/* TTL por defecto, coherente con las caches de snapshot de
   bingo y grid (5 minutos). Leida en cada uso para tests. */
function getTtlMs() {
  const parsed = Number(process.env.SHARED_PLAYER_SNAPSHOT_TTL_MS);

  if (!Number.isFinite(parsed) || parsed < 0) {
    return 5 * 60 * 1000;
  }

  return parsed;
}

/* =========================================================
   PROYECCION UNION

   Base: proyeccion de Grid (incluye sus rutas legacy
   defensivas de achievements). Se agregan las 4 rutas que
   solo proyectaba Bingo. Ninguna ruta se elimina: ninguno
   de los dos motores pierde campos que consuma hoy.
========================================================= */

export const SHARED_PLAYER_PROJECTION = [
  "_id",
  "fullName",
  "name",
  "shortName",
  "profileImage",
  "popularity",
  "clubs",
  "leagues",
  "competitions",
  "currentClub.clubId",
  "currentClub.leagueId",
  "careerHistory.clubId",
  "careerHistory.leagueId",
  "careerHistory.competitionId",
  "clubStats.clubId",
  "clubStats.goals",
  "clubStats.assists",
  "clubStats.appearances",
  "clubStats.matches",
  "competitionStats.competitionId",
  "positions",
  "position",
  "nationalities",
  "nationality",
  "totals",
  "achievements.achievementId",
  "achievements.achievementName",
  "achievements.sourceTitle",
  "achievements.needsReview",
  /* Rutas legacy defensivas de Grid (documentos historicos
     escritos fuera del schema actual). Bingo no las lee; para
     Grid son imprescindibles. */
  "achievements.title",
  "achievements.name",
  "achievements.shortName",
  "achievements._id",
  "achievements.achievement._id",
].join(" ");

/* =========================================================
   ESTADO
   ========================================================= */

/* Documentos crudos de la ultima consulta vigente. Los
   generadores derivan SUS conjuntos a partir de esta lista
   (filter crea arrays nuevos; los documentos no se mutan —
   verificado por tests). */
let cachedRawPlayers = null;
let cachedExpiresAt = 0;

/* Promesa de la consulta en ejecucion. */
let pendingPromise = null;

/* =========================================================
   CARGA COMPARTIDA
   ========================================================= */

/**
 * Carga (o recupera) el snapshot de jugadores compartido.
 *
 * Devuelve { players, cacheHit, status, queryDurationMs,
 * query }:
 *
 *   - status "miss":   esta llamada ejecuto la consulta.
 *                      `query` trae { durationMs, count }.
 *   - status "hit":    entrada vigente en memoria. `query`
 *                      es null (duracion 0, como las caches
 *                      de snapshot existentes).
 *   - status "shared": se espero la promesa de otra carga
 *                      en curso. `query` es null; la espera
 *                      real queda en queryDurationMs.
 *
 * Un rechazo de la consulta se propaga a TODOS los
 * esperantes, no cachea nada y libera el registro in-flight
 * para que el siguiente llamado reintente.
 */
export async function loadSharedPlayerSnapshot() {
  const currentTime = Date.now();

  if (cachedRawPlayers && currentTime < cachedExpiresAt) {
    return {
      players: cachedRawPlayers,
      cacheHit: true,
      status: "hit",
      queryDurationMs: 0,
      query: null,
    };
  }

  if (pendingPromise) {
    const waitStartedAt = Date.now();

    /* La promesa resuelve al wrapper { players, durationMs }. */
    const { players } = await pendingPromise;

    return {
      players,
      cacheHit: true,
      status: "shared",
      queryDurationMs: Date.now() - waitStartedAt,
      query: null,
    };
  }

  const queryStartedAt = Date.now();

  const pending = (async () => {
    const executionStartedAt = Date.now();

    const players = await Player.find({}).select(
      SHARED_PLAYER_PROJECTION,
    ).lean();

    return {
      players: players || [],
      durationMs: Date.now() - executionStartedAt,
    };
  })();

  pendingPromise = pending;

  try {
    const { players, durationMs } = await pending;

    /* Store ANTES de liberar in-flight (el finally corre con
       el valor ya calculado): una carga nueva nunca encuentra
       cache vacio y ninguna ejecucion pendiente. */
    cachedRawPlayers = players;
    cachedExpiresAt = Date.now() + getTtlMs();

    return {
      players,
      cacheHit: false,
      status: "miss",
      queryDurationMs: Date.now() - queryStartedAt,
      query: {
        durationMs,
        count: players.length,
      },
    };
  } catch (error) {
    cachedRawPlayers = null;
    cachedExpiresAt = 0;

    throw error;
  } finally {
    if (pendingPromise === pending) {
      pendingPromise = null;
    }
  }
}

/* =========================================================
   TEST HOOK
   ========================================================= */

/**
 * Limpia el snapshot compartido entre escenarios de test.
 * Los resetSnapshotCacheForTests de bingo y grid lo invocan
 * para que cada test arranque con una carga fria.
 */
export function resetSharedPlayerSnapshotForTests() {
  cachedRawPlayers = null;
  cachedExpiresAt = 0;
  pendingPromise = null;
}
