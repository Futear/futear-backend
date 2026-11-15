/**
 * Tests de la INSTRUMENTACION de la fase manual del batch —
 * SIN MongoDB real y SIN generadores reales:
 *
 *   - Metricas por etapa (manualFindMs, manualSelectionMs,
 *     manualHydrationContextMs, manualHydrateMs, manualTotalMs)
 *     y contadores (manualDocsFound, manualVariantsSelected,
 *     manualGamesReturned) en el log
 *     "[GameContent] Contenidos manuales procesados".
 *   - Contrato de respuesta intacto: 200 + { version, data }
 *     con los 8 juegos manuales resueltos.
 *   - Consultas SIN cambios (contadores de statics stubbed).
 *   - Batch solo generated (persistido en GameContentDay):
 *     log manual con ceros y 0 consultas manuales.
 *   - Error en la fase manual: 500 + log
 *     "[resolveBatchGameContent ERROR]" intacto (sin swallow
 *     nuevo).
 *
 * La instrumentacion solo LEE el reloj y agrega campos al log
 * existente; el resultado del controller es identico.
 */
import test from "node:test";
import assert from "node:assert/strict";

import GameContentDay from "../src/models/GameContentDay.js";
import GameContent from "../src/models/GameContent.js";
import Player from "../src/models/Player.js";
import Club from "../src/models/Club.js";
import Shirt from "../src/models/Shirt.js";
import Competition from "../src/models/Competition.js";
import NationalTeam from "../src/models/NationalTeam.js";
import Coach from "../src/models/Coach.js";

import { installGameContentDayHarness } from "./helpers/gameContentDayHarness.js";
import {
  buildDailyContentIdentity,
} from "../src/services/gameContent/daily/identity.js";

/* Timing reducido para las esperas del controlador. */
process.env.CONTENT_DAY_WINDOW_PAST_DAYS = "400";
process.env.CONTENT_DAY_WINDOW_FUTURE_DAYS = "400";
process.env.DEBUG_LOGS = "true";
process.env.DAILY_CONTENT_WAIT_TOTAL_MS = "500";
process.env.DAILY_CONTENT_POLL_MS = "100";

const { resolveBatchGameContent } = await import(
  "../src/controllers/gameContentController.js"
);

const DAY = "2026-11-12";
const SCOPE_ID = "68429af7587b60bfbe49342b";

const harness = installGameContentDayHarness();

/* =========================================================
   IDS DE ENTIDADES SIMULADAS
   ========================================================= */

const CAREER_PLAYER = "64e100000000000000000001";
const WORDLE_PLAYER = "64e100000000000000000002";
const LINK_TARGET = "64e100000000000000000003";
const LINKED_PLAYERS = [
  "64e100000000000000000004",
  "64e100000000000000000005",
  "64e100000000000000000006",
  "64e100000000000000000007",
  "64e100000000000000000008",
];
const CONNECTION_PLAYERS = Array.from(
  { length: 12 },
  (_, i) => `64e2000000000000000000${String(i + 1).padStart(2, "0")}`,
);
const SHIRT_ID = "64c100000000000000000001";
const SHIRT_CLUB = "64f100000000000000000001";
const WORDLE_CLUB = "64f100000000000000000002";

/* Ids de player que el SCANNER del contexto detecta
   (career + wordle-player + link: 8). Los 12 de connections
   viajan como players[].playerId y NO son detectados (gap
   conocido): los resuelve el fallback con SU propia query. */
const CONTEXT_PLAYER_IDS = [
  CAREER_PLAYER,
  WORDLE_PLAYER,
  LINK_TARGET,
  ...LINKED_PLAYERS,
];

/* =========================================================
   STUBS DE STATICS (contadores + cadenas reales)
   ========================================================= */

/* El stub NO simula filtros del servidor: devuelve TODOS los
   ids pedidos ($in) para que cada hydrator resuelva. Los
   filtros se VERIFICAN aparte (no se agregaron filtros). */
const record = {
  gameContentFind: 0,
  gameContentFilters: [],
  gameContentSorts: [],
  playerFind: 0,
  playerFilters: [],
  playerSelects: [],
  playerPopulates: 0,
  playerReject: false,
  shirtFind: 0,
  clubFind: 0,
  clubFilters: [],
  competitionFind: 0,
  coachFind: 0,
  nationalTeamFind: 0,
};

function resetRecord() {
  record.gameContentFind = 0;
  record.gameContentFilters.length = 0;
  record.gameContentSorts.length = 0;
  record.playerFind = 0;
  record.playerFilters.length = 0;
  record.playerSelects.length = 0;
  record.playerPopulates = 0;
  record.playerReject = false;
  record.shirtFind = 0;
  record.clubFind = 0;
  record.clubFilters.length = 0;
  record.competitionFind = 0;
  record.coachFind = 0;
  record.nationalTeamFind = 0;
}

let manualDocs = [];

function playerDoc(id) {
  return {
    _id: id,
    fullName: `Jugador ${String(id).slice(-4)}`,
    shortName: `J${String(id).slice(-4)}`,
    profileImage: null,
    positions: [],
    nationalities: [],
    totals: {},
  };
}

/* Player.find del CONTEXTO usa .populate().lean(); el
   FALLBACK de connections usa .select(...).lean(). Ambas
   cadenas se registran para verificar que no cambiaron. */
function playerFakeQuery(filter) {
  const query = {
    select(selection) {
      record.playerSelects.push(selection);

      return query;
    },
    populate() {
      record.playerPopulates += 1;

      return query;
    },
    lean() {
      if (record.playerReject) {
        return Promise.reject(new Error("player query fail"));
      }

      const ids = filter?._id?.$in || [];
      const docs = ids.map((id) => playerDoc(id));

      return Promise.resolve(docs);
    },
    exec() {
      return query.lean();
    },
    then(onFulfilled, onRejected) {
      return query.lean().then(onFulfilled, onRejected);
    },
  };

  return query;
}

function installManualStubs() {
  GameContent.find = (filter) => {
    record.gameContentFind += 1;
    record.gameContentFilters.push(filter);

    return {
      sort(sortArg) {
        record.gameContentSorts.push(sortArg);

        return {
          lean: async () => manualDocs,
        };
      },
    };
  };

  Player.find = (filter) => {
    record.playerFind += 1;
    record.playerFilters.push(filter);

    return playerFakeQuery(filter);
  };

  Shirt.find = () => {
    record.shirtFind += 1;

    return {
      lean: async () => [
        {
          _id: SHIRT_ID,
          ownerType: "club",
          ownerId: SHIRT_CLUB,
          badgeVariant: "classic",
          brand: "Marca",
          sponsors: [],
          type: "home",
          yearsUsed: [2024],
          images: { full: ["camiseta.png"] },
        },
      ],
    };
  };

  Club.find = (filter) => {
    record.clubFind += 1;
    record.clubFilters.push(filter);

    return {
      lean: async () => [
        { _id: SHIRT_CLUB, name: "Club Camiseta", shortName: "Camiseta", logoUrl: null },
        { _id: WORDLE_CLUB, name: "Club Wordle", shortName: "Wordle", logoUrl: null },
      ],
    };
  };

  Competition.find = () => {
    record.competitionFind += 1;

    return { lean: async () => [] };
  };

  NationalTeam.find = () => {
    record.nationalTeamFind += 1;

    return { lean: async () => [] };
  };

  Coach.find = () => {
    record.coachFind += 1;

    return { lean: async () => [] };
  };
}

/* =========================================================
   HELPERS
   ========================================================= */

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
        context: "global",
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
  resetRecord();
}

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

/* Los 8 tipos manuales del producto, en el orden del request. */
const MANUAL_TYPES = [
  "top",
  "career",
  "wordle-player",
  "wordle-club",
  "match",
  "shirt",
  "link",
  "connections",
];

/* 9 documentos: top tiene DOS variantes (order 1 y 2); el
   resto una por tipo. */
function buildManualDocs() {
  const topEntries = (variant) => [
    {
      answer: { type: "value", value: `valor-${variant}` },
      hints: [],
      reveals: [],
      primaryValue: `valor-${variant}`,
    },
  ];

  return [
    {
      gameType: "top",
      context: "global",
      scopeId: null,
      enabled: true,
      order: 1,
      payload: { entries: topEntries("a"), variant: "a" },
    },
    {
      gameType: "top",
      context: "global",
      scopeId: null,
      enabled: true,
      order: 2,
      payload: { entries: topEntries("b"), variant: "b" },
    },
    {
      gameType: "career",
      context: "global",
      scopeId: null,
      enabled: true,
      order: 1,
      payload: { playerId: CAREER_PLAYER, careerHistory: [] },
    },
    {
      gameType: "wordle-player",
      context: "global",
      scopeId: null,
      enabled: true,
      order: 1,
      payload: { playerId: WORDLE_PLAYER, words: [] },
    },
    {
      gameType: "wordle-club",
      context: "global",
      scopeId: null,
      enabled: true,
      order: 1,
      payload: { clubId: WORDLE_CLUB, words: [] },
    },
    {
      gameType: "match",
      context: "global",
      scopeId: null,
      enabled: true,
      order: 1,
      payload: {},
    },
    {
      gameType: "shirt",
      context: "global",
      scopeId: null,
      enabled: true,
      order: 1,
      payload: { shirtId: SHIRT_ID },
    },
    {
      gameType: "link",
      context: "global",
      scopeId: null,
      enabled: true,
      order: 1,
      payload: {
        type: "link",
        targetPlayer: {
          type: "entity",
          entityType: "player",
          entityId: LINK_TARGET,
        },
        linkedPlayers: LINKED_PLAYERS.map((entityId) => ({
          type: "entity",
          entityType: "player",
          entityId,
        })),
      },
    },
    {
      gameType: "connections",
      context: "global",
      scopeId: null,
      enabled: true,
      order: 1,
      payload: {
        players: CONNECTION_PLAYERS.map((playerId) => ({ playerId })),
        groups: [0, 1, 2].map((groupIndex) => ({
          id: `group-${groupIndex + 1}`,
          connection: {
            title: `Conexión ${groupIndex + 1}`,
            description: "Descripción",
          },
          playerIds: CONNECTION_PLAYERS.slice(
            groupIndex * 4,
            groupIndex * 4 + 4,
          ),
        })),
      },
    },
  ];
}

/* =========================================================
   1. LOS 8 MANUALES: METRICAS + CONSULTAS SIN CAMBIOS
   ========================================================= */

test("fase manual: 8 juegos resueltos, metricas por etapa y consultas sin cambios", async () => {
  installManualStubs();
  resetHarness();
  manualDocs = buildManualDocs();

  const captured = captureConsole();

  let res;

  try {
    res = await runBatch(
      MANUAL_TYPES.map((gameType) => ({ gameType, source: "manual" })),
    );
  } finally {
    captured.restore();
  }

  /* Contrato de respuesta intacto. */
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.version, DAY);
  assert.deepEqual(Object.keys(res.body.data).sort(), [...MANUAL_TYPES].sort());

  /* Los 8 juegos manuales se siguen resolviendo (sanidad de
     payloads minimos por hydrator). */
  assert.equal(res.body.data.top.variant, "a");
  assert.equal(res.body.data.shirt.shirt._id, SHIRT_ID);
  assert.equal(res.body.data.shirt.shirt.owner._id, SHIRT_CLUB);
  /* hydrateLink devuelve targetPlayer/linkedPlayers normalizados
     (con targetPlayer: {...player}). */
  assert.equal(res.body.data.link.targetPlayer._id, LINK_TARGET);
  assert.equal(res.body.data.link.linkedPlayers.length, 5);
  assert.equal(res.body.data.connections.players.length, 12);
  assert.equal(res.body.data.connections.groups.length, 3);
  assert.equal(res.body.data.career.player._id, CAREER_PLAYER);
  assert.equal(res.body.data["wordle-player"].player._id, WORDLE_PLAYER);
  assert.equal(res.body.data["wordle-club"].club._id, WORDLE_CLUB);

  /* CONSULTAS SIN CAMBIOS: GameContent.find x1 con el filtro
     y el sort originales. */
  assert.equal(record.gameContentFind, 1);
  assert.deepEqual(record.gameContentFilters[0], {
    context: "global",
    scopeId: null,
    enabled: true,
    gameType: { $in: MANUAL_TYPES },
  });
  assert.deepEqual(record.gameContentSorts[0], { gameType: 1, order: 1 });

  /* Contexto: Player.find x1 ($in con los 8 ids detectados)
     con .populate(), igual que antes. */
  assert.equal(record.playerFind, 2);
  assert.deepEqual(
    [...record.playerFilters[0]._id.$in].sort(),
    [...CONTEXT_PLAYER_IDS].sort(),
  );
  assert.equal(record.playerPopulates, 1);
  assert.equal(record.playerSelects.length, 1);

  /* Fallback de connections: 2da query con SU select
     especifico, sin populate y sin cambios. */
  assert.deepEqual(
    [...record.playerFilters[1]._id.$in].sort(),
    [...CONNECTION_PLAYERS].sort(),
  );
  assert.equal(record.playerSelects[0], "_id profileImage shortName fullName");

  /* Shirt + Club del owner: 1 c/u. Sin queries extra: las
     entidades simuladas no aportan competitions/coaches/
     nationalTeams. */
  assert.equal(record.shirtFind, 1);
  assert.equal(record.clubFind, 1);
  assert.equal(record.competitionFind, 0);
  assert.equal(record.coachFind, 0);
  assert.equal(record.nationalTeamFind, 0);

  /* LOG: metricas de la fase manual. */
  const manualLogs = captured.entries.filter(
    (entry) => entry.label === "[GameContent] Contenidos manuales procesados",
  );

  assert.equal(manualLogs.length, 1);

  const log = manualLogs[0].fields;

  /* Correlacion con el request. */
  assert.equal(typeof log.requestId, "string");
  assert.ok(log.requestId.length > 0);

  assert.equal(log.count, 8);
  assert.equal(log.manualDocsFound, 9);
  assert.equal(log.manualVariantsSelected, 8);
  assert.equal(log.manualGamesReturned, 8);

  for (const key of [
    "manualTotalMs",
    "manualFindMs",
    "manualSelectionMs",
    "manualHydrationContextMs",
    "manualHydrateMs",
    "durationMs",
  ]) {
    assert.equal(typeof log[key], "number", `${key} numerica`);
    assert.ok(log[key] >= 0, `${key} no negativa`);
  }

  /* Reloj monotonic: el total de la fase NO puede ser menor
     que ninguna etapa que corre dentro de ella. */
  for (const key of [
    "manualFindMs",
    "manualSelectionMs",
    "manualHydrationContextMs",
    "manualHydrateMs",
  ]) {
    assert.ok(
      log.manualTotalMs >= log[key],
      `manualTotalMs >= ${key}`,
    );
  }

  /* Correlacion con el log final del batch. */
  const batchLogs = captured.entries.filter(
    (entry) => entry.label === "[GameContent] Batch listo",
  );

  assert.equal(batchLogs.length, 1);
  assert.equal(batchLogs[0].fields.requestId, log.requestId);
  assert.equal(batchLogs[0].fields.returnedGames, 8);
  assert.equal(batchLogs[0].fields.manualGames, 8);
});

/* =========================================================
   2. BATCH SOLO GENERATED PERSISTIDO: FASE MANUAL EN CEROS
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

test("batch solo generated persistido: log manual con ceros y 0 consultas manuales", async () => {
  installManualStubs();
  resetHarness();
  manualDocs = [];

  /* Snapshot PERSISTIDO y ready en GameContentDay: la fase
     generated NO invoca al generador. */
  const bingoIdentity = buildDailyContentIdentity({
    context: "club",
    gameType: "bingo",
    scopeId: SCOPE_ID,
    entityId: SCOPE_ID,
    day: DAY,
  });

  harness.seed(identityKeyFor(bingoIdentity), {
    status: "ready",
    content: {
      type: "generated",
      gameType: "bingo",
      context: "club",
      scopeId: SCOPE_ID,
      generatedAt: Date.UTC(2026, 10, 12),
      seed: "persistido",
      payload: { players: ["p1"], rows: ["row-1"] },
    },
    completedAt: new Date(),
  });

  const captured = captureConsole();

  let res;

  try {
    res = await runBatch(
      [{ gameType: "bingo", source: "generated" }],
      {
        context: "club",
        scopeId: SCOPE_ID,
        entityId: SCOPE_ID,
      },
    );
  } finally {
    captured.restore();
  }

  /* El generated persistido se sirve intacto. */
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.data.bingo.seed, "persistido");

  /* FASE MANUAL: 0 consultas (GameContent.find nunca se
     llama) y log con ceros. */
  assert.equal(record.gameContentFind, 0);
  assert.equal(record.playerFind, 0);
  assert.equal(record.shirtFind, 0);
  assert.equal(record.clubFind, 0);

  const manualLogs = captured.entries.filter(
    (entry) => entry.label === "[GameContent] Contenidos manuales procesados",
  );

  assert.equal(manualLogs.length, 1);

  const log = manualLogs[0].fields;

  assert.equal(log.count, 0);
  assert.equal(log.manualDocsFound, 0);
  assert.equal(log.manualVariantsSelected, 0);
  assert.equal(log.manualGamesReturned, 0);
  assert.equal(log.manualFindMs, 0);
  assert.equal(log.manualSelectionMs, 0);
  assert.equal(log.manualHydrationContextMs, 0);
  assert.equal(log.manualHydrateMs, 0);
  assert.ok(log.manualTotalMs >= 0);
  assert.equal(typeof log.requestId, "string");

  /* El juego SI llego por via persistida. */
  const batchLogs = captured.entries.filter(
    (entry) => entry.label === "[GameContent] Batch listo",
  );

  assert.equal(batchLogs.length, 1);
  assert.equal(batchLogs[0].fields.generatedSources.persisted, 1);
  assert.equal(batchLogs[0].fields.generatedSources.generated, 0);
});

/* =========================================================
   3. ERROR EN LA FASE MANUAL: MANEJO INTACTO (500 + LOG)
   ========================================================= */

test("fase manual con error: 500 + [resolveBatchGameContent ERROR], sin swallow nuevo", async () => {
  installManualStubs();
  resetHarness();
  manualDocs = buildManualDocs().filter(
    (doc) => doc.gameType === "wordle-player",
  );

  /* El rechazo ocurre DENTRO de buildHydrationContext
     (Promise.all de Player+Shirt): el catch FINAL del
     controller debe seguir siendo el unico manejador. */
  record.playerReject = true;

  const captured = captureConsole();

  let res;

  try {
    res = await runBatch([{ gameType: "wordle-player", source: "manual" }]);
  } finally {
    captured.restore();
  }

  assert.equal(res.statusCode, 500);
  assert.deepEqual(res.body, { error: "Internal server error" });

  const errorLogs = captured.entries.filter(
    (entry) => entry.label === "[resolveBatchGameContent ERROR]",
  );

  assert.equal(errorLogs.length, 1);
  assert.equal(typeof errorLogs[0].fields.requestId, "string");
  assert.equal(errorLogs[0].fields.message, "player query fail");

  /* El log de fase manual NO se emite: el error la aborta
     antes (comportamiento preexistente, sin swallow nuevo). */
  const manualLogs = captured.entries.filter(
    (entry) => entry.label === "[GameContent] Contenidos manuales procesados",
  );

  assert.equal(manualLogs.length, 0);
});
