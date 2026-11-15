/**
 * Regresion de los BATCH GUARDS del controller:
 *
 *   1. Ventana de dias (default de produccion, dias
 *      DINAMICOS respecto de ahora): fuera de ventana ->
 *      HTTP 400 ANTES de cualquier consulta de MongoDB.
 *   2. Limites de games[]: vacio y cap -> HTTP 400 sin
 *      consultas.
 *   3. Comportamiento preservado: entradas malformadas se
 *      ignoran, duplicados tolerados, dia valido -> 200.
 *
 * Sin MongoDB real ni generadores: GameContent.find queda
 * stubbeado con respuesta vacia y CONTADOR (los 400 deben
 * producir cero consultas). No se setea la ventana por env:
 * estos tests ejercitan el DEFAULT de produccion con days
 * relativos a HOY.
 */
import test from "node:test";
import assert from "node:assert/strict";

import GameContent from "../src/models/GameContent.js";

process.env.DAILY_CONTENT_WAIT_TOTAL_MS = "500";
process.env.DAILY_CONTENT_POLL_MS = "100";

const { resolveBatchGameContent } = await import(
  "../src/controllers/gameContentController.js"
);

const {
  getZoneDayKey,
} = await import("../src/services/gameContent/daily/dayWindow.js");

/* =========================================================
   DIAS DINAMICOS (aritmetica civil propia, independiente)
   ========================================================= */

function toDayKey(nowMs) {
  const d = new Date(nowMs);
  return [
    d.getUTCFullYear(),
    String(d.getUTCMonth() + 1).padStart(2, "0"),
    String(d.getUTCDate()).padStart(2, "0"),
  ].join("-");
}

function offsetDayKey(days) {
  return toDayKey(
    Date.now() + days * 86400000,
  );
}

const DAY_TODAY = getZoneDayKey(Date.now());
const DAY_YESTERDAY = offsetDayKey(-1);
const DAY_TOMORROW = offsetDayKey(1);
const DAY_MINUS_2 = offsetDayKey(-2);
const DAY_PLUS_3 = offsetDayKey(3);

/* =========================================================
   STUB MINIMO + CONTADOR DE CONSULTAS
   ========================================================= */

let gameContentFindCount = 0;

GameContent.find = () => {
  gameContentFindCount += 1;

  return {
    sort: () => ({
      lean: async () => [],
    }),
  };
};

function createResMock() {
  const res = {
    statusCode: 200,
    body: null,

    /* Igual que en manualContentCache.test.js: el controller
       setea el ETag de version. */
    set() {
      return res;
    },

    status(code) {
      this.statusCode = code;

      return this;
    },

    json(data) {
      res.body = data;

      return res;
    },
  };

  return res;
}

async function runBatch(games, overrides = {}) {
  const res = createResMock();

  await resolveBatchGameContent(
    {
      query: {
        context: "global",
        games: JSON.stringify(games),
        day: DAY_TODAY,
        ...overrides,
      },
    },
    res,
  );

  return res;
}

const unknownManual = () => [{ gameType: "game-inexistente", source: "manual" }];

/* =========================================================
   1. VENTANA DE DIAS
   ========================================================= */

test("ventana: hoy, ayer y manana son aceptados (200)", async () => {
  for (const day of [DAY_TODAY, DAY_YESTERDAY, DAY_TOMORROW]) {
    const res = await runBatch(unknownManual(), { day });

    assert.equal(res.statusCode, 200, day);
    assert.equal(res.body.version, day);
  }
});

test("ventana: dia lejano pasado -> 400 sin consultas", async () => {
  gameContentFindCount = 0;

  const res = await runBatch(unknownManual(), { day: "2020-01-01" });

  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error, "Day outside allowed window");
  assert.equal(gameContentFindCount, 0);
});

test("ventana: hoy - 2 dias -> 400 sin consultas", async () => {
  gameContentFindCount = 0;

  const res = await runBatch(unknownManual(), { day: DAY_MINUS_2 });

  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error, "Day outside allowed window");
  assert.equal(gameContentFindCount, 0);
});

test("ventana: hoy + 3 dias -> 400 sin consultas", async () => {
  gameContentFindCount = 0;

  const res = await runBatch(unknownManual(), { day: DAY_PLUS_3 });

  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error, "Day outside allowed window");
  assert.equal(gameContentFindCount, 0);
});

test("ventana: el 400 ocurre antes del parse de games", async () => {
  /* games invalido + day fuera de ventana: el error debe
     ser de VENTANA (la ventana se evalua antes). */
  gameContentFindCount = 0;

  const res = await runBatch(null, { day: "2020-01-01" });

  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error, "Day outside allowed window");
  assert.equal(gameContentFindCount, 0);
});

/* =========================================================
   2. LIMITES DE games[]
   ========================================================= */

test("limite: batch vacio -> 400 sin consultas", async () => {
  gameContentFindCount = 0;

  const res = await runBatch([]);

  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error, "Games must not be empty");
  assert.equal(gameContentFindCount, 0);
});

test("limite: 33 juegos (cap + 1) -> 400 sin consultas", async () => {
  gameContentFindCount = 0;

  const games = Array.from(
    { length: 33 },
    (_, i) => ({ gameType: `game-inexistente-${i}`, source: "manual" }),
  );

  const res = await runBatch(games);

  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error, "Too many games");
  assert.equal(gameContentFindCount, 0);
});

test("limite: 32 juegos (cap exacto) pasa la validacion", async () => {
  /* 32 tipos manual inexistentes: la fase manual corre
     (1 consulta) y responde 200 con data parcial. */
  gameContentFindCount = 0;

  const games = Array.from(
    { length: 32 },
    (_, i) => ({ gameType: `game-inexistente-${i}`, source: "manual" }),
  );

  const res = await runBatch(games);

  assert.equal(res.statusCode, 200);
  assert.equal(gameContentFindCount, 1);
});

/* =========================================================
   3. COMPORTAMIENTO PRESERVADO
   ========================================================= */

test("malformados: entradas sin gameType se ignoran, no rechazan", async () => {
  gameContentFindCount = 0;

  const res = await runBatch([
    null,
    "texto",
    {},
    { gameType: null },
    { gameType: "   " },
    ...unknownManual(),
  ]);

  assert.equal(res.statusCode, 200);
  /* Solo la entrada valida alcanza la fase manual. */
  assert.equal(gameContentFindCount, 1);
});

test("duplicados de gameType: tolerados (comportamiento preservado)", async () => {
  gameContentFindCount = 0;

  const res = await runBatch([
    { gameType: "game-inexistente", source: "manual" },
    { gameType: "game-inexistente", source: "manual" },
  ]);

  assert.equal(res.statusCode, 200);
  assert.equal(gameContentFindCount, 1);
});
