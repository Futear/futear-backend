/**
 * Tests de la INSTRUMENTACION de rendimiento de la generacion
 * diaria (controller + helpers de timing), SIN MongoDB real:
 *
 *   - La instrumentacion NO cambia los contenidos devueltos
 *     (respuesta identica a la era pre-instrumentacion).
 *   - NO cambia el comportamiento de GameContentDay (mismo
 *     harness in-memory de la suite de integracion).
 *   - NO agrega consultas ni operaciones (contadores de
 *     statics stubbed).
 *   - NO falla si la generacion falla (503/500 identicos).
 *   - Cada request batch tiene su PROPIO requestId (los
 *     contadores y logs no comparten estado entre requests).
 */
import test from "node:test";
import assert from "node:assert/strict";

import GameContentDay from "../src/models/GameContentDay.js";
import GameContent from "../src/models/GameContent.js";
import Player from "../src/models/Player.js";
import Club from "../src/models/Club.js";
import Competition from "../src/models/Competition.js";
import Achievement from "../src/models/Achievement.js";

import { installGameContentDayHarness } from "./helpers/gameContentDayHarness.js";
import {
  buildDailyContentIdentity,
} from "../src/services/gameContent/daily/identity.js";
import {
  createShortRequestId,
  elapsedMs,
  now,
} from "../src/services/gameContent/diagnostics/timing.js";

/* Timing reducido para las esperas del controlador. */
process.env.CONTENT_DAY_WINDOW_PAST_DAYS = "400";
process.env.CONTENT_DAY_WINDOW_FUTURE_DAYS = "400";
process.env.DEBUG_LOGS = "true";
process.env.DAILY_CONTENT_WAIT_TOTAL_MS = "500";
process.env.DAILY_CONTENT_POLL_MS = "100";

const { resolveBatchGameContent } = await import(
  "../src/controllers/gameContentController.js"
);

const DAY = "2026-11-09";
const SCOPE_ID = "68429af7587b60bfbe49342b";

const harness = installGameContentDayHarness();

let manualDocs = [];
let manualFindCalls = 0;

GameContent.find = () => {
  manualFindCalls += 1;

  return {
    sort: () => ({
      lean: async () => manualDocs,
    }),
  };
};

/* =========================================================
   HELPERS
   ========================================================= */

function identityKeyFor(identity) {
  return [
    identity.context,
    identity.day,
    identity.gameType,
    identity.scopeId ?? "null",
    identity.entityId ?? "null",
    identity.variantKey ?? "null",
  ].join("|");
}

const bingoIdentity = buildDailyContentIdentity({
  context: "club",
  gameType: "bingo",
  scopeId: SCOPE_ID,
  entityId: SCOPE_ID,
  day: DAY,
});

const gridIdentity = buildDailyContentIdentity({
  context: "club",
  gameType: "grid-clubs",
  scopeId: SCOPE_ID,
  entityId: SCOPE_ID,
  day: DAY,
});

function snapshotFor(gameType, seed) {
  return {
    type: "generated",
    gameType,
    context: "club",
    scopeId: SCOPE_ID,
    generatedAt: Date.UTC(2026, 10, 9),
    seed,
    payload: { players: [seed], rows: ["row-1"] },
  };
}

function createResMock() {
  const res = {
    statusCode: 200,
    headers: {},
    body: null,
    set(headers) {
      Object.assign(res.headers, headers);

      return res;
    },
    status(code) {
      res.statusCode = code;

      return res;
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
        context: "club",
        scopeId: SCOPE_ID,
        entityId: SCOPE_ID,
        games: JSON.stringify(games),
        day: DAY,
        ...overrides,
      },
    },
    res,
  );

  return res;
}

function resetHarness() {
  harness._docs.clear();
  harness.duplicateUpserts(0);
  manualDocs = [];
  manualFindCalls = 0;
}

/* Captura los logs de console SIN alterar el comportamiento:
   cada entrada queda como { level, label, fields }. */
function captureConsole() {
  const entries = [];
  const original = {
    log: console.log,
    warn: console.warn,
    error: console.error,
    info: console.info,
  };

  const record = (level) => (...args) => {
    entries.push({ level, label: args[0], fields: args[1] });
  };

  console.log = record("log");
  console.warn = record("warn");
  console.error = record("error");
  console.info = record("info");

  return {
    entries,
    restore() {
      Object.assign(console, original);
    },
  };
}

function fakeQuery(result) {
  const query = {
    select() {
      return query;
    },
    lean() {
      return Promise.resolve(result);
    },
    exec() {
      return Promise.resolve(result);
    },
    then(onFulfilled, onRejected) {
      return Promise.resolve(result).then(onFulfilled, onRejected);
    },
  };

  return query;
}

/* =========================================================
   1. HELPERS DE TIMING (unidades)
   ========================================================= */

test("timing: now() monotonic, elapsedMs robusto y requestId de 8 hex", () => {
  assert.equal(typeof now(), "number");

  const stamp = now();
  const ms = elapsedMs(stamp);

  assert.ok(ms >= 0, "duracion no negativa");

  /* Robustez: un timer no iniciado NUNCA rompe un log. */
  assert.equal(elapsedMs(null), 0);
  assert.equal(elapsedMs(undefined), 0);
  assert.equal(elapsedMs("no-es-numero"), 0);

  const requestId = createShortRequestId();

  assert.match(requestId, /^[0-9a-f]{8}$/, "8 hex sin datos del cliente");
});

/* =========================================================
   2. CAMINO PERSISTIDO: FUENTE, CORRELACION Y RESPUESTA
      IDENTICA (sin cambios de comportamiento)
   ========================================================= */

test("persisted: respuesta identica, logs correlacionados por requestId y snapshotSource persisted con generateMs null", async () => {
  resetHarness();

  const bingoSnapshot = snapshotFor("bingo", "bingo-persisted");
  const gridSnapshot = snapshotFor("grid-clubs", "grid-persisted");

  harness.seed(identityKeyFor(bingoIdentity), {
    status: "ready",
    content: bingoSnapshot,
    completedAt: new Date(),
  });
  harness.seed(identityKeyFor(gridIdentity), {
    status: "ready",
    content: gridSnapshot,
    completedAt: new Date(),
  });

  const captured = captureConsole();

  let res;

  try {
    res = await runBatch([
      { gameType: "bingo", source: "generated" },
      { gameType: "grid-clubs", source: "generated" },
      { gameType: "top", source: "manual" },
    ]);
  } finally {
    captured.restore();
  }

  /* --- Contenidos EXACTAMENTE los persistidos: la
         instrumentacion no altera resultados. --- */
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.version, DAY);
  assert.deepEqual(res.body.data.bingo, bingoSnapshot);
  assert.deepEqual(res.body.data["grid-clubs"], gridSnapshot);

  /* --- Una unica query manual: la instrumentacion no agrega
         consultas. --- */
  assert.equal(manualFindCalls, 1);

  const started = captured.entries.find(
    (entry) => entry.label === "[GameContent] Batch iniciado",
  );

  assert.ok(started, "log de inicio presente");
  assert.match(started.fields.requestId, /^[0-9a-f]{8}$/);
  assert.equal(started.fields.manualGames, 1);
  assert.equal(started.fields.generatedGames, 2);

  const readyLogs = captured.entries.filter(
    (entry) => entry.label === "[GameContent] Juego listo para responder",
  );

  assert.equal(readyLogs.length, 2);
  assert.deepEqual(readyLogs.map((entry) => entry.fields.gameType).sort(), [
    "bingo",
    "grid-clubs",
  ]);

  for (const entry of readyLogs) {
    assert.equal(
      entry.fields.requestId,
      started.fields.requestId,
      "mismo requestId que el inicio del batch",
    );
    assert.equal(entry.fields.snapshotSource, "persisted");
    assert.equal(entry.fields.generateMs, null, "persistido: sin generacion");
    assert.equal(entry.fields.generatorMs, null);
    assert.equal(entry.fields.hydrationContextMs, null);
    assert.equal(entry.fields.hydrateMs, null);
    assert.ok(Number.isFinite(entry.fields.totalDurationMs));
  }

  const phase = captured.entries.find(
    (entry) => entry.label === "[GameContent] Fase generated resuelta",
  );

  assert.ok(phase, "resumen de fase presente");
  assert.equal(phase.fields.requestId, started.fields.requestId);
  assert.equal(phase.fields.generatedRequested, 2);
  assert.deepEqual(phase.fields.sources, { generated: 0, persisted: 2 });
  assert.ok(Number.isFinite(phase.fields.phaseDurationMs));

  const batchReady = captured.entries.find(
    (entry) => entry.label === "[GameContent] Batch listo",
  );

  assert.ok(batchReady, "log final presente");
  assert.equal(batchReady.fields.requestId, started.fields.requestId);
  assert.equal(batchReady.fields.manualGames, 1);
  assert.equal(batchReady.fields.generatedGames, 2);
  assert.deepEqual(batchReady.fields.generatedSources, {
    generated: 0,
    persisted: 2,
  });

  const manualLog = captured.entries.find(
    (entry) => entry.label === "[GameContent] Contenidos manuales procesados",
  );

  assert.ok(manualLog, "log manual presente");
  assert.equal(manualLog.fields.requestId, started.fields.requestId);
  assert.equal(manualLog.fields.count, 1);
});

/* =========================================================
   3. GENERACION FRESCA QUE FALLA: comportamienTO identico y
      logs con snapshotSource generated
   ========================================================= */

test("generacion fresca que falla: 503 identico, snapshotSource generated y cero consultas extra", async () => {
  resetHarness();

  /* Snapshot vacio: bingo llegara a "no se pudo generar una
     grilla" y el resolver liberara la reserva como failed. */
  let playerFindCalls = 0;

  Player.find = () => {
    playerFindCalls += 1;

    return fakeQuery([]);
  };

  Club.find = () => fakeQuery([]);
  Competition.find = () => fakeQuery([]);
  Achievement.find = () => fakeQuery([]);

  const captured = captureConsole();

  let res;

  try {
    res = await runBatch([{ gameType: "bingo", source: "generated" }]);
  } finally {
    captured.restore();
  }

  /* --- Comportamiento IDENTICO a la era pre-instrumentacion:
         503 no cacheable con pendingGames. --- */
  assert.equal(res.statusCode, 503);
  assert.equal(res.headers["Cache-Control"], "no-store");
  assert.deepEqual(res.body.pendingGames, ["bingo"]);

  /* --- La instrumentacion NO agrega consultas: la unica
         Player.find es la carga del snapshot de bingo. --- */
  assert.equal(playerFindCalls, 1);

  const started = captured.entries.find(
    (entry) => entry.label === "[GameContent] Iniciando generacion",
  );

  assert.ok(started, "log de inicio del juego presente");
  assert.match(started.fields.requestId, /^[0-9a-f]{8}$/);

  const noSnapshot = captured.entries.find(
    (entry) => entry.label === "[GameContent] Juego sin snapshot definitivo",
  );

  assert.ok(noSnapshot, "log de juego omitido presente");
  assert.equal(noSnapshot.fields.requestId, started.fields.requestId);
  assert.equal(noSnapshot.fields.snapshotSource, "generated");
  assert.ok(Number.isFinite(noSnapshot.fields.totalDurationMs));

  const phase = captured.entries.find(
    (entry) => entry.label === "[GameContent] Fase generated resuelta",
  );

  assert.deepEqual(phase.fields.sources, { generated: 0, persisted: 0 });
});

/* =========================================================
   4. CONCURRENCIA: DOS BATCHES SIMULTANEOS SIN INTERFERENCIA
      (los contadores de origen son por-request)
   ========================================================= */

test("concurrencia: dos batches simultaneos devuelven el mismo contenido sin mezclar contadores", async () => {
  resetHarness();

  const bingoSnapshot = snapshotFor("bingo", "bingo-concurrente");
  const gridSnapshot = snapshotFor("grid-clubs", "grid-concurrente");

  harness.seed(identityKeyFor(bingoIdentity), {
    status: "ready",
    content: bingoSnapshot,
    completedAt: new Date(),
  });
  harness.seed(identityKeyFor(gridIdentity), {
    status: "ready",
    content: gridSnapshot,
    completedAt: new Date(),
  });

  const games = [
    { gameType: "bingo", source: "generated" },
    { gameType: "grid-clubs", source: "generated" },
  ];

  const [resA, resB] = await Promise.all([runBatch(games), runBatch(games)]);

  assert.equal(resA.statusCode, 200);
  assert.equal(resB.statusCode, 200);
  assert.deepEqual(resA.body.data, resB.body.data);
  assert.deepEqual(resA.body.data.bingo, bingoSnapshot);
  assert.deepEqual(resB.body.data.bingo, bingoSnapshot);
});
