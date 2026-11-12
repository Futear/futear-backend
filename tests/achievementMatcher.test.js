/**
 * Tests unitarios del matcheo de logros de Bingo y Grid — SIN
 * MongoDB real y SIN generacion completa:
 *
 *   - preservacion de achievementId
 *   - matcheo por achievementName (sin id)
 *   - matcheo por sourceTitle via alias del catalogo
 *   - exclusion de needsReview (entrada y catalogo)
 *   - jugadores sin logros
 *   - id inexistente en el catalogo
 *   - entradas con details/sourceData grandes: sin efecto
 *   - Grid: formas legacy (title/name/shortName/_id propio o
 *     anidado) que la proyeccion conserva a proposito
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  buildAchievementNameIndex as buildBingoAchievementNameIndex,
  getPlayerAchievementMatches,
} from "../src/services/gameContent/generators/bingo.js";

import {
  buildAchievementNameIndex as buildGridAchievementNameIndex,
  getAchievementIds,
} from "../src/services/gameContent/generators/grid.js";

import {
  ACHIEVEMENT_CATALOG,
  ACHIEVEMENT_IDS,
  buildAchievementDetails,
  achievementEntry,
} from "./helpers/snapshotStubs.js";

function bingoMatcher() {
  const achievementsById = new Map(
    ACHIEVEMENT_CATALOG.map((achievement) => [achievement._id, achievement]),
  );
  const nameIndex = buildBingoAchievementNameIndex(ACHIEVEMENT_CATALOG);

  return (player) =>
    getPlayerAchievementMatches(player, achievementsById, nameIndex).map(
      (achievement) => achievement._id,
    );
}

function gridMatcher() {
  const achievementsById = new Map(
    ACHIEVEMENT_CATALOG.filter(
      (achievement) =>
        achievement.enabled !== false && achievement.needsReview !== true,
    ).map((achievement) => [String(achievement._id), achievement]),
  );
  const nameIndex = buildGridAchievementNameIndex(achievementsById);

  return (player) => getAchievementIds(player, { achievementsById, achievementNameIndex: nameIndex });
}

/* =========================================================
   BINGO
   ========================================================= */

test("bingo matcher: id preservado, nombre, sourceTitle y exclusion needsReview", () => {
  const match = bingoMatcher();

  /* Por achievementId. */
  assert.deepEqual(
    match({ achievements: [achievementEntry(ACHIEVEMENT_IDS.UCL)] }),
    [ACHIEVEMENT_IDS.UCL],
  );

  /* Por achievementName sin id. */
  assert.deepEqual(
    match({
      achievements: [
        achievementEntry(null, { achievementName: "Balón de Oro" }),
      ],
    }),
    [ACHIEVEMENT_IDS.BALON],
  );

  /* Por sourceTitle con alias del catalogo (transfermarktNames). */
  assert.deepEqual(
    match({
      achievements: [
        achievementEntry(null, { sourceTitle: "The Best FIFA Men's Player" }),
      ],
    }),
    [ACHIEVEMENT_IDS.FIFA],
  );

  /* needsReview excluido aunque el id sea valido. */
  assert.deepEqual(
    match({
      achievements: [
        achievementEntry(ACHIEVEMENT_IDS.UCL, { needsReview: true }),
      ],
    }),
    [],
  );

  /* Jugador sin logros y formas degeneradas. */
  assert.deepEqual(match({ achievements: [] }), []);
  assert.deepEqual(match({}), []);
  assert.deepEqual(match(null), []);
  assert.deepEqual(match({ achievements: null }), []);

  /* Id inexistente en el catalogo: sin match. */
  assert.deepEqual(
    match({
      achievements: [
        achievementEntry("64deadbeefdeadbeefdeadbe", {
          achievementName: "Logro desconocido",
        }),
      ],
    }),
    [],
  );

  /* Catalogo needsReview / desactivado / debajo del umbral:
     sin match aunque la entrada del jugador sea valida. */
  for (const id of [
    ACHIEVEMENT_IDS.REVIEW,
    ACHIEVEMENT_IDS.DISABLED,
    ACHIEVEMENT_IDS.LOW,
  ]) {
    assert.deepEqual(match({ achievements: [achievementEntry(id)] }), []);
  }

  /* Detalles grandes y count no afectan el matcheo. */
  const bigEntry = {
    ...achievementEntry(ACHIEVEMENT_IDS.MUNDIAL),
    count: 99,
    details: buildAchievementDetails(),
    sourceData: { raw: "y".repeat(500) },
  };

  assert.deepEqual(
    match({ achievements: [bigEntry] }),
    [ACHIEVEMENT_IDS.MUNDIAL],
  );
});

test("bingo matcher: index de nombres excluye catalogos no elegibles", () => {
  const nameIndex = buildBingoAchievementNameIndex(ACHIEVEMENT_CATALOG);

  assert.ok(!nameIndex.has("logro en revision"));
  assert.ok(!nameIndex.has("logro desactivado"));
  assert.ok(!nameIndex.has("logro menor"));
  assert.ok(nameIndex.has("balon de oro"));
});

/* =========================================================
   GRID
   ========================================================= */

test("grid matcher: id preservado, nombre, sourceTitle y exclusion needsReview", () => {
  const match = gridMatcher();

  /* Por achievementId. */
  assert.deepEqual(
    match({ achievements: [achievementEntry(ACHIEVEMENT_IDS.UCL)] }),
    [String(ACHIEVEMENT_IDS.UCL)],
  );

  /* Por achievementName sin id. */
  assert.deepEqual(
    match({
      achievements: [
        achievementEntry(null, { achievementName: "Balón de Oro" }),
      ],
    }),
    [String(ACHIEVEMENT_IDS.BALON)],
  );

  /* Por sourceTitle con alias del catalogo. */
  assert.deepEqual(
    match({
      achievements: [
        achievementEntry(null, { sourceTitle: "The Best FIFA Men's Player" }),
      ],
    }),
    [String(ACHIEVEMENT_IDS.FIFA)],
  );

  /* needsReview excluido aunque el id sea valido. */
  assert.deepEqual(
    match({
      achievements: [
        achievementEntry(ACHIEVEMENT_IDS.UCL, { needsReview: true }),
      ],
    }),
    [],
  );

  /* Jugador sin logros. Nota: a diferencia de bingo
     (player?.achievements), getAchievementIds de grid usa
     player.achievements || [] — comportamiento preexistente;
     en produccion el jugador siempre es un documento. */
  assert.deepEqual(match({ achievements: [] }), []);
  assert.deepEqual(match({}), []);

  /* Detalles grandes no afectan. */
  const bigEntry = {
    ...achievementEntry(ACHIEVEMENT_IDS.PICHI),
    count: 50,
    details: buildAchievementDetails(),
  };

  assert.deepEqual(
    match({ achievements: [bigEntry] }),
    [String(ACHIEVEMENT_IDS.PICHI)],
  );

  /* Varias asociaciones: ids unicos. */
  const ids = match({
    achievements: [
      achievementEntry(ACHIEVEMENT_IDS.UCL),
      achievementEntry(null, { achievementName: "Champions League" }),
      achievementEntry(ACHIEVEMENT_IDS.MUNDIAL),
    ],
  });

  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.includes(String(ACHIEVEMENT_IDS.UCL)));
  assert.ok(ids.includes(String(ACHIEVEMENT_IDS.MUNDIAL)));
});

/* Formas legacy que la proyeccion de Grid conserva a proposito
   (getAchievementIds / getAchievementAssociationNames leen
   defensivamente estos campos para documentos historicos). */
test("grid matcher: formas legacy de documentos historicos", () => {
  const match = gridMatcher();

  /* Campo title en lugar de sourceTitle. */
  assert.deepEqual(
    match({
      achievements: [
        { title: "Champions League", needsReview: false },
      ],
    }),
    [String(ACHIEVEMENT_IDS.UCL)],
  );

  /* Campo name del catalogo embebido. */
  assert.deepEqual(
    match({
      achievements: [{ name: "Copa del Mundo", needsReview: false }],
    }),
    [String(ACHIEVEMENT_IDS.MUNDIAL)],
  );

  /* shortName embebido. */
  assert.deepEqual(
    match({
      achievements: [{ shortName: "Pichichi", needsReview: false }],
    }),
    [String(ACHIEVEMENT_IDS.PICHI)],
  );

  /* _id propio que coincide con un logro del catalogo. */
  assert.deepEqual(
    match({
      achievements: [{ _id: ACHIEVEMENT_IDS.RECORD, needsReview: false }],
    }),
    [String(ACHIEVEMENT_IDS.RECORD)],
  );

  /* achievement anidado con _id. */
  assert.deepEqual(
    match({
      achievements: [
        {
          achievement: { _id: ACHIEVEMENT_IDS.MUNDIAL },
          needsReview: false,
        },
      ],
    }),
    [String(ACHIEVEMENT_IDS.MUNDIAL)],
  );

  /* Asociacion como string crudo. */
  assert.deepEqual(
    match({ achievements: ["Champions League"] }),
    [String(ACHIEVEMENT_IDS.UCL)],
  );
});
