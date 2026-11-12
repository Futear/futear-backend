/**
 * Tests del diagnostico currentClubDistribution de Bingo y de
 * la equivalencia con/sin detalles de logros — SIN MongoDB
 * real:
 *
 *   - El pool contiene objetos normalizados por
 *     playerForContent (sin currentClub); el diagnostico debe
 *     resolverse sobre los documentos ORIGINALES del snapshot.
 *   - El payload del juego NO expone currentClub.
 *   - Generacion con details (forma vieja) y sin details
 *     (nueva proyeccion): payload identico (random fijo;
 *     generatedAt/seed excluidos de la comparacion).
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  generateBingoContent,
  resetSnapshotCacheForTests as resetBingoSnapshotCache,
} from "../src/services/gameContent/generators/bingo.js";

import {
  generateGridClubsContent,
  resetSnapshotCacheForTests as resetGridSnapshotCache,
} from "../src/services/gameContent/generators/grid.js";

import {
  CLUB_IDS,
  captureConsole,
  createRecord,
  installSnapshotStubs,
  withFixedRandom,
} from "./helpers/snapshotStubs.js";

/* =========================================================
   DIAGNOSTICO currentClubDistribution
   ========================================================= */

test("bingo: currentClubDistribution usa los documentos originales del pool", async () => {
  resetBingoSnapshotCache();

  const record = createRecord();
  installSnapshotStubs(record, { includeDetails: false });

  const captured = captureConsole();

  let content;

  try {
    content = await generateBingoContent({
      context: "global",
      scopeId: "global",
    });
  } finally {
    captured.restore();
  }

  const log = captured.entries.find(
    (entry) => entry.label === "[Bingo] Grilla generada",
  );

  assert.ok(log, "log de grilla generada presente");

  /* El pool completo son los 40 jugadores simulados. */
  assert.equal(log.fields.playerPool, 40);
  assert.equal(log.fields.uniquePlayersInPool, 40);

  /* Distribucion REAL (docs originales): 13/13/12 + 2 sin club
     actual. El artefacto previo reportaba 40 x
     "sin-club-actual". */
  const distribution = log.fields.currentClubDistribution;
  const counts = new Map(
    distribution.map((entry) => [entry.clubId, entry.count]),
  );

  assert.equal(counts.get(CLUB_IDS[0]), 13);
  assert.equal(counts.get(CLUB_IDS[1]), 13);
  assert.equal(counts.get(CLUB_IDS[2]), 12);
  assert.equal(counts.get("sin-club-actual"), 2);
  assert.equal(distribution.length, 4);
  assert.equal(
    distribution.reduce((sum, entry) => sum + entry.count, 0),
    40,
  );

  /* El payload del juego NO expone currentClub. */
  for (const player of content.payload.playerPool) {
    assert.ok(!("currentClub" in player));
    assert.deepEqual(Object.keys(player).sort(), [
      "_id",
      "fullName",
      "popularity",
      "profileImage",
      "shortName",
    ]);
  }
});

/* =========================================================
   EQUIVALENCIA CON/SIN DETALLES
   ========================================================= */

test("bingo: payload identico con details (forma vieja) y sin details (nueva proyeccion)", async () => {
  let withDetails;
  let withoutDetails;

  resetBingoSnapshotCache();
  installSnapshotStubs(createRecord(), { includeDetails: true });

  await withFixedRandom(async () => {
    withDetails = await generateBingoContent({
      context: "global",
      scopeId: "global",
    });
  });

  resetBingoSnapshotCache();
  installSnapshotStubs(createRecord(), { includeDetails: false });

  await withFixedRandom(async () => {
    withoutDetails = await generateBingoContent({
      context: "global",
      scopeId: "global",
    });
  });

  /* generatedAt y seed son variables; el payload es
     determinista: objetivos, soluciones y pool identicos. */
  assert.deepEqual(withoutDetails.payload, withDetails.payload);
});

test("grid clubs: payload identico con details y sin details (random fijo)", async () => {
  let withDetails;
  let withoutDetails;

  resetGridSnapshotCache();
  installSnapshotStubs(createRecord(), { includeDetails: true });

  await withFixedRandom(async () => {
    withDetails = await generateGridClubsContent({
      context: "global",
      scopeId: "global",
    });
  });

  resetGridSnapshotCache();
  installSnapshotStubs(createRecord(), { includeDetails: false });

  await withFixedRandom(async () => {
    withoutDetails = await generateGridClubsContent({
      context: "global",
      scopeId: "global",
    });
  });

  assert.deepEqual(withoutDetails.payload, withDetails.payload);
});
