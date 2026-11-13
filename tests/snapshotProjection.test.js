/**
 * Tests de proyecciones e instrumentacion del snapshot de
 * Bingo y Grid — SIN MongoDB real:
 *
 *   Bingo: sin achievements.count ni achievements.details.
 *   Grid:  4 rutas de logros (+ rutas legacy defensivas) en
 *          lugar del array completo.
 *   Ambos: 4 consultas por carga fresca (una por coleccion)
 *          y metricas por consulta. S-O1: la consulta de
 *          Player es COMPARTIDA (Player.find({}) con
 *          proyeccion union); Bingo filtra por imagen en
 *          Node (hasProfileImage, superconjunto estrico del
 *          filtro Mongo anterior aplicado sobre el mismo
 *          conjunto final).
 *   Grid:  reutilizacion del snapshot compartido entre
 *          grid-clubs y grid-mixed (4 consultas en TOTAL).
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  generateBingoContent,
  resetSnapshotCacheForTests as resetBingoSnapshotCache,
} from "../src/services/gameContent/generators/bingo.js";

import {
  resetSharedPlayerSnapshotForTests,
} from "../src/services/gameContent/generators/playerSnapshot.js";

import {
  generateGridClubsContent,
  generateGridMixedContent,
  resetSnapshotCacheForTests as resetGridSnapshotCache,
} from "../src/services/gameContent/generators/grid.js";

import {
  PLAYER_COUNT,
  assertPerQueryMetrics,
  captureConsole,
  createRecord,
  installSnapshotStubs,
} from "./helpers/snapshotStubs.js";

const EXPECTED_FINDS = { Player: 1, Club: 1, Competition: 1, Achievement: 1 };

/* =========================================================
   BINGO
   ========================================================= */

test("bingo: proyeccion sin count/details, 4 consultas y metricas por consulta", async () => {
  resetBingoSnapshotCache();
  resetSharedPlayerSnapshotForTests();

  const record = createRecord();
  installSnapshotStubs(record, { includeDetails: true });

  const captured = captureConsole();

  try {
    await generateBingoContent({ context: "global", scopeId: "global" });
  } finally {
    captured.restore();
  }

  /* Cantidad de consultas SIN cambios. */
  assert.deepEqual(record.find, EXPECTED_FINDS);

  /* Filtros. S-O1: el filtro de Player es el COMPARTIDO
     ({}, igual al de Grid); el filtro de imagen de Bingo
     vive ahora en Node (hasProfileImage) y produce el mismo
     conjunto final — verificado en playerSnapshot.test.js. */
  assert.deepEqual(record.playerFilters[0], {});
  assert.deepEqual(record.clubFilters[0], {});
  assert.deepEqual(record.competitionFilters[0], { probability: { $gt: 0 } });
  assert.deepEqual(record.achievementFilters[0], { importance: { $gt: 70 } });

  /* Proyeccion: logros sin count/details, resto intacto. */
  const selectParts = record.selects[0].split(" ");

  assert.ok(!selectParts.includes("achievements.count"));
  assert.ok(!selectParts.includes("achievements.details"));
  assert.ok(!selectParts.includes("achievements"));

  for (const field of [
    "achievements.achievementId",
    "achievements.achievementName",
    "achievements.sourceTitle",
    "achievements.needsReview",
    "clubs",
    "leagues",
    "competitions",
    "currentClub.clubId",
    "careerHistory.clubId",
    "clubStats.goals",
    "clubStats.appearances",
    "competitionStats.competitionId",
    "positions",
    "position",
    "nationalities",
    "nationality",
    "totals",
  ]) {
    assert.ok(selectParts.includes(field), `conserva ${field}`);
  }

  /* Metricas por consulta en el log de carga fresca. */
  const snapshotLogs = captured.entries.filter(
    (entry) => entry.label === "[Bingo] Snapshot cargado",
  );

  assert.equal(snapshotLogs.length, 1, "un solo log de carga fresca");
  assert.equal(snapshotLogs[0].fields.cacheHit, false);

  assertPerQueryMetrics(snapshotLogs[0].fields.queries, {
    players: PLAYER_COUNT,
    clubs: 6,
    competitions: 4,
    /* El stub simula el filtro del servidor (importance > 70). */
    achievements: 8,
  });

  /* Cache hit: segunda generacion SIN nuevas consultas ni log. */
  const before = { ...record.find };

  await generateBingoContent({ context: "global", scopeId: "global" });

  assert.deepEqual(record.find, before, "cache hit no reconsulta");

  const snapshotLogsAfter = captured.entries.filter(
    (entry) => entry.label === "[Bingo] Snapshot cargado",
  );

  /* captured sigue capturando: console.info fue restaurado, asi
     que el conteo no cambia tras restore(). */
  assert.equal(snapshotLogsAfter.length, 1);
});

/* =========================================================
   GRID
   ========================================================= */

test("grid: proyeccion con rutas de logros y metricas por consulta", async () => {
  resetGridSnapshotCache();
  resetSharedPlayerSnapshotForTests();

  const record = createRecord();
  installSnapshotStubs(record, { includeDetails: false });

  const captured = captureConsole();

  let clubsPayload;
  let mixedPayload;

  try {
    const clubs = await generateGridClubsContent({
      context: "global",
      scopeId: "global",
    });
    const mixed = await generateGridMixedContent({
      context: "global",
      scopeId: "global",
    });

    clubsPayload = clubs.payload;
    mixedPayload = mixed.payload;
  } finally {
    captured.restore();
  }

  /* REUTILIZACION: 4 consultas en TOTAL para los dos juegos. */
  assert.deepEqual(record.find, EXPECTED_FINDS);

  /* Filtros SIN cambios. */
  assert.deepEqual(record.playerFilters[0], {});
  assert.deepEqual(record.clubFilters[0], { probability: { $gt: 0 } });
  assert.deepEqual(record.competitionFilters[0], { probability: { $gt: 0 } });
  assert.deepEqual(record.achievementFilters[0], {
    enabled: true,
    needsReview: { $ne: true },
    importance: { $gt: 70 },
  });

  /* Proyeccion: rutas especificas, nunca el array completo. */
  const selectParts = record.selects[0].split(" ");

  assert.ok(!selectParts.includes("achievements"));

  for (const field of [
    "achievements.achievementId",
    "achievements.achievementName",
    "achievements.sourceTitle",
    "achievements.needsReview",
    "clubs",
    "leagues",
    "competitions",
    "currentClub.clubId",
    "careerHistory.clubId",
    "clubStats.goals",
    "competitionStats.competitionId",
    "positions",
    "nationalities",
  ]) {
    assert.ok(selectParts.includes(field), `conserva ${field}`);
  }

  /* Log de carga fresca: UNA sola vez con metricas. */
  const snapshotLogs = captured.entries.filter(
    (entry) => entry.label === "[Grid] Snapshot cargado",
  );

  assert.equal(snapshotLogs.length, 1, "un solo log de carga fresca");
  assert.equal(snapshotLogs[0].fields.cacheHit, false);

  assertPerQueryMetrics(snapshotLogs[0].fields.queries, {
    players: PLAYER_COUNT,
    clubs: 6,
    competitions: 4,
    /* Grid: el filtro del servidor deja 6 catalogos. */
    achievements: 6,
  });

  /* El segundo juego reuso la memoria. */
  const datosLogs = captured.entries.filter(
    (entry) => entry.label === "[Grid] Datos disponibles",
  );

  assert.equal(datosLogs.length, 2);
  assert.equal(datosLogs[0].fields.cacheHit, false);
  assert.equal(datosLogs[0].fields.modeCacheHit, false);
  assert.equal(datosLogs[1].fields.cacheHit, true);
  assert.equal(datosLogs[1].fields.modeCacheHit, false);

  /* Ambos juegos generaron 9 celdas (sanidad del mock). */
  assert.equal(Object.keys(clubsPayload.validPlayers).length, 9);
  assert.equal(Object.keys(mixedPayload.validPlayers).length, 9);
});
