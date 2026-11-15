/**
 * Tests de la CACHE de contenidos manuales (A-O1) — SIN
 * MongoDB real y SIN generadores reales:
 *
 *   - miss -> hit: segunda peticion con 0 consultas y el
 *     mismo JSON exacto (equivale a la respuesta original).
 *   - Aislamiento por context, scopeId, day y gameTypes;
 *     entityId NO forma parte de la clave (supuesto
 *     verificado).
 *   - Deduplicacion in-flight de peticiones simultaneas.
 *   - TTL y eviccion acotada.
 *   - Respuestas incompletas (hydrator null / faltantes) y
 *     errores NUNCA se cachean.
 *   - La mutacion de una respuesta no corrompe el cache.
 *   - Fase generated persistida intacta en batches mixtos.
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
  buildManualCacheKey,
  getCachedManualBatch,
  getInFlightManualBatch,
  resetManualContentCacheForTests,
  resolveManualBatch,
} from "../src/services/gameContent/manual/manualContentCache.js";
import {
  buildDailyContentIdentity,
} from "../src/services/gameContent/daily/identity.js";

process.env.CONTENT_DAY_WINDOW_PAST_DAYS = "400";
process.env.CONTENT_DAY_WINDOW_FUTURE_DAYS = "400";
process.env.DEBUG_LOGS = "true";
process.env.DAILY_CONTENT_WAIT_TOTAL_MS = "500";
process.env.DAILY_CONTENT_POLL_MS = "100";

const { resolveBatchGameContent } = await import(
  "../src/controllers/gameContentController.js"
);

const DAY = "2026-11-12";
const DAY_2 = "2026-11-13";
const SCOPE_ID = "68429af7587b60bfbe49342b";
const SCOPE_ID_2 = "68429af7587b60bfbe49342c";

const harness = installGameContentDayHarness();

/* =========================================================
   IDS SIMULADAS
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

/* =========================================================
   STUBS (mismo patron que manualPhaseMetrics.test.js)
   ========================================================= */

const record = {
  gameContentFind: 0,
  gameContentFilters: [],
  playerFind: 0,
  playerSelects: [],
  shirtFind: 0,
  clubFind: 0,
  competitionFind: 0,
  coachFind: 0,
  nationalTeamFind: 0,
  playerReject: false,
  playerDelayMs: 0,
};

function resetRecord() {
  record.gameContentFind = 0;
  record.gameContentFilters.length = 0;
  record.playerFind = 0;
  record.playerSelects.length = 0;
  record.shirtFind = 0;
  record.clubFind = 0;
  record.competitionFind = 0;
  record.coachFind = 0;
  record.nationalTeamFind = 0;
  record.playerReject = false;
  record.playerDelayMs = 0;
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

function installStubs() {
  GameContent.find = (filter) => {
    record.gameContentFind += 1;
    record.gameContentFilters.push(filter);

    return {
      sort: () => ({
        lean: async () => manualDocs,
      }),
    };
  };

  Player.find = (filter) => {
    record.playerFind += 1;

    const ids = filter?._id?.$in || [];

    const query = {
      select() {
        record.playerSelects.push(filter);

        return query;
      },
      populate() {
        return query;
      },
      lean() {
        if (record.playerReject) {
          return Promise.reject(new Error("player query fail"));
        }

        const docs = ids.map((id) => playerDoc(id));

        if (record.playerDelayMs > 0) {
          return new Promise((resolve) =>
            setTimeout(() => resolve(docs), record.playerDelayMs),
          );
        }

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

  Club.find = () => {
    record.clubFind += 1;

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

const fullManualGames = () =>
  MANUAL_TYPES.map((gameType) => ({ gameType, source: "manual" }));

function captureConsole() {
  const entries = [];
  const original = {
    log: console.log,
    warn: console.warn,
    error: console.error,
    info: console.info,
  };

  const recordConsole = (level) => (...args) => {
    entries.push({ level, label: args[0], fields: args[1] });
  };

  console.log = recordConsole("log");
  console.warn = recordConsole("warn");
  console.error = recordConsole("error");
  console.info = recordConsole("info");

  return {
    entries,
    restore() {
      Object.assign(console, original);
    },
  };
}

function manualLogsOf(captured) {
  return captured.entries.filter(
    (entry) =>
      entry.label === "[GameContent] Contenidos manuales procesados",
  );
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function freshState() {
  harness._docs.clear();
  harness.duplicateUpserts(0);
  resetRecord();
  resetManualContentCacheForTests();
}

/* 9 documentos: top con DOS variantes (order 1 y 2) para
   verificar la rotacion diaria; el resto uno por tipo. */
function buildManualDocs() {
  const topEntries = (variant) => [
    {
      answer: { type: "value", value: `valor-${variant}` },
      hints: [],
      reveals: [],
      primaryValue: `valor-${variant}`,
    },
  ];

  const doc = (gameType, order, payload) => ({
    gameType,
    context: "global",
    scopeId: null,
    enabled: true,
    order,
    payload,
  });

  return [
    doc("top", 1, { entries: topEntries("a"), variant: "a" }),
    doc("top", 2, { entries: topEntries("b"), variant: "b" }),
    doc("career", 1, { playerId: CAREER_PLAYER, careerHistory: [] }),
    doc("wordle-player", 1, { playerId: WORDLE_PLAYER, words: [] }),
    doc("wordle-club", 1, { clubId: WORDLE_CLUB, words: [] }),
    doc("match", 1, {}),
    doc("shirt", 1, { shirtId: SHIRT_ID }),
    doc("link", 1, {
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
    }),
    doc("connections", 1, {
      players: CONNECTION_PLAYERS.map((playerId) => ({ playerId })),
      groups: [0, 1, 2].map((groupIndex) => ({
        id: `group-${groupIndex + 1}`,
        connection: { title: `Conexion ${groupIndex + 1}`, description: "D" },
        playerIds: CONNECTION_PLAYERS.slice(
          groupIndex * 4,
          groupIndex * 4 + 4,
        ),
      })),
    }),
  ];
}

/* Conexiones INVALIDAS (grupos de 3): hydrateConnections
   devuelve null -> fase incompleta -> NUNCA cacheable. */
function buildManualDocsWithBrokenConnections() {
  const docs = buildManualDocs();
  const connections = docs[docs.length - 1];

  connections.payload.groups = connections.payload.groups.map(
    (group, index) => ({
      ...group,
      playerIds: CONNECTION_PLAYERS.slice(index * 3, index * 3 + 3),
    }),
  );

  return docs;
}

/* =========================================================
   1. MISS -> HIT: 0 CONSULTAS Y JSON IDENTICO
   ========================================================= */

test("A-O1: miss inicial, hit sin consultas y respuesta JSON identica", async () => {
  installStubs();
  freshState();
  manualDocs = buildManualDocs();

  const captured = captureConsole();

  let res1;
  let res2;

  try {
    res1 = await runBatch(fullManualGames());

    resetRecord();

    res2 = await runBatch(fullManualGames());
  } finally {
    captured.restore();
  }

  /* Ambas 200 con los 8 juegos. */
  assert.equal(res1.statusCode, 200);
  assert.equal(res2.statusCode, 200);
  assert.deepEqual(Object.keys(res1.body.data).sort(), [...MANUAL_TYPES].sort());

  /* EQUIVALENCIA: el JSON servido desde cache es IDENTICO
     al de la peticion que ejecuto la fase completa. */
  assert.deepEqual(res2.body, res1.body);
  assert.equal(JSON.stringify(res2.body), JSON.stringify(res1.body));

  /* HIT: 0 consultas de la fase manual. */
  assert.equal(record.gameContentFind, 0);
  assert.equal(record.playerFind, 0);
  assert.equal(record.shirtFind, 0);
  assert.equal(record.clubFind, 0);
  assert.equal(record.competitionFind, 0);

  /* LOGS: un log por request, con SU PROPIO requestId. */
  const logs = manualLogsOf(captured);
  assert.equal(logs.length, 2);
  assert.notEqual(logs[0].fields.requestId, logs[1].fields.requestId);

  const missLog = logs[0].fields;
  const hitLog = logs[1].fields;

  assert.equal(missLog.manualCacheStatus, "miss");
  assert.equal(missLog.manualDocsFound, 9);
  assert.equal(missLog.manualVariantsSelected, 8);
  assert.equal(missLog.manualGamesReturned, 8);
  assert.ok(missLog.manualTotalMs >= missLog.manualFindMs);
  assert.ok(missLog.manualTotalMs >= missLog.manualHydrationContextMs);
  assert.ok(missLog.manualTotalMs >= missLog.manualHydrateMs);

  /* HIT: sin trabajo propio — etapas en 0, docs en 0,
     contadores coherentes con la entrada y edad presente. */
  assert.equal(hitLog.manualCacheStatus, "hit");
  assert.equal(hitLog.manualDocsFound, 0);
  assert.equal(hitLog.manualFindMs, 0);
  assert.equal(hitLog.manualSelectionMs, 0);
  assert.equal(hitLog.manualHydrationContextMs, 0);
  assert.equal(hitLog.manualHydrateMs, 0);
  assert.ok(typeof hitLog.manualTotalMs === "number");
  assert.ok(hitLog.manualTotalMs >= 0);
  assert.equal(hitLog.manualVariantsSelected, 8);
  assert.equal(hitLog.manualGamesReturned, 8);
  assert.equal(typeof hitLog.manualCacheAgeMs, "number");
  assert.ok(hitLog.manualCacheAgeMs >= 0);
});

/* =========================================================
   2. EQUIVALENCIA: MISS SIN CACHE (TTL 0) == HIT
   ========================================================= */

test("A-O1: la respuesta cacheada equivale a una corrida sin cache (TTL 0)", async () => {
  installStubs();
  freshState();
  manualDocs = buildManualDocs();

  let resSinCache;

  /* TTL 0 desactiva el cache: cada request recalcula. */
  process.env.MANUAL_CONTENT_CACHE_TTL_MS = "0";

  try {
    resSinCache = await runBatch(fullManualGames());
  } finally {
    delete process.env.MANUAL_CONTENT_CACHE_TTL_MS;
  }

  resetRecord();

  const captured = captureConsole();

  let resMiss;
  let resHit;

  try {
    resMiss = await runBatch(fullManualGames());
    resHit = await runBatch(fullManualGames());
  } finally {
    captured.restore();
  }

  const logs = manualLogsOf(captured);

  assert.equal(logs[0].fields.manualCacheStatus, "miss");
  assert.equal(logs[1].fields.manualCacheStatus, "hit");

  /* El JSON de la corrida SIN cache es identico al del hit:
     la copia JSON-segura no altera la representacion. */
  assert.deepEqual(resHit.body, resSinCache.body);
  assert.deepEqual(resMiss.body, resSinCache.body);
});

/* =========================================================
   3. CLAVE: AISLAMIENTO POR SCOPE/DIA/TIPOS; entityId NO
   ========================================================= */

test("A-O1: clave — aislamiento por day/context/scopeId/tipos, entityId ignorado", async () => {
  installStubs();
  freshState();
  manualDocs = buildManualDocs();

  const captured = captureConsole();

  let resBase;
  let resOtroDia;
  let resOtroContexto;
  let resOtroScope;
  let resOtroOrden;
  let resOtroEntityId;
  let resSubset;

  try {
    resBase = await runBatch(fullManualGames());

    /* distinto day -> rotacion elige la OTRA variante de top
       (2026-11-13: 115 dias desde 2026-07-21, 115 % 2 = 1,
       paridad opuesta a 2026-11-12: 114 % 2 = 0) -> MISS. */
    resOtroDia = await runBatch(fullManualGames(), { day: DAY_2 });

    /* distinto context -> MISS. */
    resOtroContexto = await runBatch(fullManualGames(), {
      context: "club",
      scopeId: SCOPE_ID,
      entityId: SCOPE_ID,
    });

    /* distinto scopeId -> MISS. */
    resOtroScope = await runBatch(fullManualGames(), {
      context: "club",
      scopeId: SCOPE_ID_2,
      entityId: SCOPE_ID_2,
    });

    /* mismo conjunto en OTRO orden -> MISMA clave -> HIT. */
    resOtroOrden = await runBatch(
      [...MANUAL_TYPES].reverse().map((gameType) => ({
        gameType,
        source: "manual",
      })),
    );

    /* distinto entityId, mismo scopeId -> HIT (el entityId
       NO forma parte de la clave; supuesto verificado). */
    resOtroEntityId = await runBatch(fullManualGames(), {
      entityId: SCOPE_ID_2,
    });

    /* subset distinto -> clave PROPIA (miss), sin
       contaminar el full-set. */
    resSubset = await runBatch([
      { gameType: "top", source: "manual" },
      { gameType: "career", source: "manual" },
    ]);
  } finally {
    captured.restore();
  }

  /* full-set: 4 misses (base, otro dia, otro contexto,
     otro scope) + 2 hits (orden + entityId) = 4 ejecuciones
     del find; subset: 1 mas. */
  assert.equal(record.gameContentFind, 5);

  /* Rotacion diaria intacta: cada dia su variante.
     (2026-07-21: 114 % 2 = 0 -> "a"; 115 % 2 = 1 -> "b".) */
  assert.equal(resBase.body.data.top.variant, "a");
  assert.equal(resOtroDia.body.data.top.variant, "b");

  const logs = manualLogsOf(captured);
  const statuses = logs.map((log) => log.fields.manualCacheStatus);

  assert.deepEqual(statuses, [
    "miss", // base
    "miss", // otro dia
    "miss", // otro contexto
    "miss", // otro scope
    "hit", // otro orden (misma clave que base)
    "hit", // otro entityId (misma clave que base)
    "miss", // subset
  ]);

  /* El hit por orden entrega el MISMO contenido que base. */
  assert.deepEqual(resOtroOrden.body, resBase.body);
  assert.deepEqual(resOtroEntityId.body, resBase.body);
});

/* =========================================================
   4. DEDUPLICACION IN-FLIGHT
   ========================================================= */

test("A-O1: peticiones simultaneas comparten UNA ejecucion (miss + shared)", async () => {
  installStubs();
  freshState();
  manualDocs = buildManualDocs();

  /* La ejecucion compartida tarda: la 2a peticion llega
     mientras la 1a esta en el find/contexto. */
  record.playerDelayMs = 40;

  const captured = captureConsole();

  let res1;
  let res2;

  try {
    [res1, res2] = await Promise.all([
      runBatch(fullManualGames()),
      runBatch(fullManualGames()),
    ]);
  } finally {
    captured.restore();
  }

  /* UNA sola ejecucion de la fase: 1 find, 1 query de
     contexto, 1 fallback (los de la ejecucion compartida). */
  assert.equal(record.gameContentFind, 1);
  assert.equal(record.playerFind, 2);
  assert.equal(record.shirtFind, 1);
  assert.equal(record.clubFind, 1);

  /* Ambas 200 con el MISMO contenido. */
  assert.equal(res1.statusCode, 200);
  assert.equal(res2.statusCode, 200);
  assert.deepEqual(res2.body, res1.body);

  const logs = manualLogsOf(captured);
  const statuses = logs.map((log) => log.fields.manualCacheStatus).sort();

  assert.deepEqual(statuses, ["miss", "shared"]);

  const missLog = logs.find(
    (log) => log.fields.manualCacheStatus === "miss",
  ).fields;
  const sharedLog = logs.find(
    (log) => log.fields.manualCacheStatus === "shared",
  ).fields;

  /* El shared NO reutiliza tiempos historicos: etapas en 0
     y docs en 0; manualTotalMs incluye su espera real y
     cada uno conserva su requestId. */
  assert.equal(sharedLog.manualDocsFound, 0);
  assert.equal(sharedLog.manualFindMs, 0);
  assert.equal(sharedLog.manualHydrationContextMs, 0);
  assert.equal(sharedLog.manualHydrateMs, 0);
  assert.ok(sharedLog.manualTotalMs >= 0);
  assert.equal(sharedLog.manualVariantsSelected, 8);
  assert.equal(sharedLog.manualGamesReturned, 8);
  assert.notEqual(missLog.requestId, sharedLog.requestId);
  assert.notEqual(missLog.manualTotalMs, undefined);
  assert.ok(missLog.manualTotalMs >= missLog.manualHydrateMs);

  /* Tercera peticion posterior: HIT ya resuelto. */
  resetRecord();

  const captured2 = captureConsole();

  let res3;

  try {
    res3 = await runBatch(fullManualGames());
  } finally {
    captured2.restore();
  }

  assert.equal(record.gameContentFind, 0);
  assert.deepEqual(res3.body, res1.body);
  assert.equal(manualLogsOf(captured2)[0].fields.manualCacheStatus, "hit");
});

/* =========================================================
   5. TTL: EXPIRACION -> RECOMPUTO
   ========================================================= */

test("A-O1: TTL vencido re-ejecuta la fase (miss) con consultas frescas", async () => {
  installStubs();
  freshState();
  manualDocs = buildManualDocs();

  process.env.MANUAL_CONTENT_CACHE_TTL_MS = "30";

  const captured = captureConsole();

  let res1;
  let res2;

  try {
    res1 = await runBatch(fullManualGames());
    await sleep(60);
    resetRecord();
    res2 = await runBatch(fullManualGames());
  } finally {
    delete process.env.MANUAL_CONTENT_CACHE_TTL_MS;
    captured.restore();
  }

  assert.equal(res1.statusCode, 200);
  assert.equal(res2.statusCode, 200);
  assert.deepEqual(res2.body, res1.body);

  /* Tras el TTL vencido la fase se ejecuta de nuevo. */
  assert.equal(record.gameContentFind, 1);
  assert.equal(record.playerFind, 2);

  const logs = manualLogsOf(captured);

  assert.equal(logs[0].fields.manualCacheStatus, "miss");
  assert.equal(logs[1].fields.manualCacheStatus, "miss");
});

/* =========================================================
   6. EVICCION ACOTADA
   ========================================================= */

test("A-O1: tope de entradas evicta la mas vieja (FIFO)", async () => {
  installStubs();
  freshState();
  manualDocs = buildManualDocs();

  process.env.MANUAL_CONTENT_CACHE_MAX_ENTRIES = "1";

  const captured = captureConsole();

  let resA1;
  let resB1;
  let resA2;

  try {
    /* Entrada A (global). */
    resA1 = await runBatch(fullManualGames());

    /* Entrada B (otro scope): desaloja A (tope 1). */
    resB1 = await runBatch(fullManualGames(), {
      context: "club",
      scopeId: SCOPE_ID,
      entityId: SCOPE_ID,
    });

    resetRecord();

    /* A otra vez: su entrada fue evictada -> MISS con
       consultas frescas. */
    resA2 = await runBatch(fullManualGames());
  } finally {
    delete process.env.MANUAL_CONTENT_CACHE_MAX_ENTRIES;
    captured.restore();
  }

  assert.equal(record.gameContentFind, 1);

  const statuses = manualLogsOf(captured).map(
    (log) => log.fields.manualCacheStatus,
  );

  assert.deepEqual(statuses, ["miss", "miss", "miss"]);

  /* El contenido re-computado sigue siendo equivalente. */
  assert.deepEqual(resA2.body, resA1.body);
  assert.equal(resB1.statusCode, 200);
});

/* =========================================================
   7. INCOMPLETOS Y ERRORES: NUNCA SE CACHEAN
   ========================================================= */

test("A-O1: hydrator null -> respuesta incompleta NO cacheada (reintento integro)", async () => {
  installStubs();
  freshState();
  manualDocs = buildManualDocsWithBrokenConnections();

  const captured = captureConsole();

  let res1;
  let res2;

  try {
    res1 = await runBatch(fullManualGames());
    resetRecord();
    res2 = await runBatch(fullManualGames());
  } finally {
    captured.restore();
  }

  /* hydrateConnections null: la clave queda ausente
     (comportamiento actual). */
  assert.equal(res1.statusCode, 200);
  assert.equal(res1.body.data.connections, undefined);
  assert.equal(Object.keys(res1.body.data).length, 7);

  /* La fase incompleta NO se guardo: la 2a peticion
     re-ejecuta TODO el flujo (miss). */
  assert.equal(record.gameContentFind, 1);
  assert.equal(record.playerFind, 2);

  const statuses = manualLogsOf(captured).map(
    (log) => log.fields.manualCacheStatus,
  );

  assert.deepEqual(statuses, ["miss", "miss"]);

  /* Y el reintento produce la misma respuesta incompleta. */
  assert.deepEqual(res2.body, res1.body);
});

test("A-O1: error en la fase manual no cachea; el siguiente request funciona y cachea", async () => {
  installStubs();
  freshState();
  manualDocs = buildManualDocs().filter(
    (doc) => doc.gameType === "wordle-player",
  );

  const captured = captureConsole();

  let resError;

  try {
    record.playerReject = true;
    resError = await runBatch([{ gameType: "wordle-player", source: "manual" }]);
  } finally {
    captured.restore();
  }

  /* Manejo de error intacto (500 + log, sin swallow). */
  assert.equal(resError.statusCode, 500);
  assert.deepEqual(resError.body, { error: "Internal server error" });

  const errorLogs = captured.entries.filter(
    (entry) => entry.label === "[resolveBatchGameContent ERROR]",
  );

  assert.equal(errorLogs.length, 1);

  resetRecord();

  /* El request siguiente re-ejecuta (no hubo cache del
     fallo) y ahora SI completa -> miss -> hit. */
  const captured2 = captureConsole();

  let resOk1;
  let resOk2;

  try {
    resOk1 = await runBatch([{ gameType: "wordle-player", source: "manual" }]);
    resetRecord();
    resOk2 = await runBatch([{ gameType: "wordle-player", source: "manual" }]);
  } finally {
    captured2.restore();
  }

  assert.equal(resOk1.statusCode, 200);
  assert.equal(resOk2.statusCode, 200);
  assert.deepEqual(resOk2.body, resOk1.body);
  assert.equal(record.gameContentFind, 0);

  const statuses = manualLogsOf(captured2).map(
    (log) => log.fields.manualCacheStatus,
  );

  assert.deepEqual(statuses, ["miss", "hit"]);
});

/* =========================================================
   8. MUTACION DE RESPUESTA NO CORROMPE EL CACHE
   ========================================================= */

test("A-O1: mutar la respuesta recibida no altera las respuestas siguientes", async () => {
  installStubs();
  freshState();
  manualDocs = buildManualDocs();

  const captured = captureConsole();

  let res1;
  let res2;

  try {
    res1 = await runBatch(fullManualGames());

    const jsonAntesDeMutacion = JSON.stringify(res1.body);

    /* Mutacion agresiva de la respuesta del request 1. */
    res1.body.data.top.variant = "MUTADO";
    res1.body.data.top.entries.push({ intruso: true });
    res1.body.data.career.player.nuevaPropiedad = "x";

    res2 = await runBatch(fullManualGames());

    /* El hit entrega el contenido PRISTINO original. */
    assert.equal(JSON.stringify(res2.body), jsonAntesDeMutacion);
    assert.equal(res2.body.data.top.variant, "a");
    assert.equal(res2.body.data.top.entries.length, 1);
    assert.equal("nuevaPropiedad" in res2.body.data.career.player, false);
  } finally {
    captured.restore();
  }
});

/* =========================================================
   9. BATCH MIXTO: GENERATED PERSISTIDO INTACTO
   ========================================================= */

test("A-O1: batch mixto — manual cacheado, generated persistido intacto", async () => {
  installStubs();
  freshState();
  manualDocs = buildManualDocs();

  /* Snapshot ready persistido para bingo (fase generated). */
  const bingoIdentity = buildDailyContentIdentity({
    context: "club",
    gameType: "bingo",
    scopeId: SCOPE_ID,
    entityId: SCOPE_ID,
    day: DAY,
  });

  const identityKey = [
    bingoIdentity.context,
    bingoIdentity.day,
    bingoIdentity.gameType,
    bingoIdentity.scopeId ?? "null",
    bingoIdentity.entityId ?? "null",
    bingoIdentity.variantKey ?? "null",
  ].join("|");

  harness.seed(identityKey, {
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

  const overrides = {
    context: "club",
    scopeId: SCOPE_ID,
    entityId: SCOPE_ID,
  };

  const games = [
    ...fullManualGames(),
    { gameType: "bingo", source: "generated" },
  ];

  const captured = captureConsole();

  let res1;
  let res2;

  try {
    res1 = await runBatch(games, overrides);
    resetRecord();
    res2 = await runBatch(games, overrides);
  } finally {
    captured.restore();
  }

  /* 9 juegos: 8 manuales + bingo persistido. */
  assert.equal(res1.statusCode, 200);
  assert.equal(res2.statusCode, 200);
  assert.equal(Object.keys(res1.body.data).length, 9);
  assert.equal(res1.body.data.bingo.seed, "persistido");

  /* Respuestas identicas entre miss y hit. */
  assert.deepEqual(res2.body, res1.body);

  /* El hit NO repite la fase manual... */
  assert.equal(record.gameContentFind, 0);
  assert.equal(record.playerFind, 0);

  /* ...pero la fase generated SIGUE resolviendo por su
     camino persistido (GameContentDay intacto). */
  const log1 = manualLogsOf(captured)[0].fields;
  const log2 = manualLogsOf(captured)[1].fields;

  assert.equal(log1.manualCacheStatus, "miss");
  assert.equal(log2.manualCacheStatus, "hit");

  const batchLogs = captured.entries.filter(
    (entry) => entry.label === "[GameContent] Batch listo",
  );

  assert.equal(batchLogs.length, 2);
  assert.equal(batchLogs[0].fields.generatedSources.persisted, 1);
  assert.equal(batchLogs[0].fields.generatedSources.generated, 0);
  assert.equal(batchLogs[1].fields.generatedSources.generated, 0);
  assert.equal(batchLogs[1].fields.manualGames, 8);
  assert.equal(batchLogs[1].fields.returnedGames, 9);
});

/* =========================================================
   10. UNIDADES: buildManualCacheKey
   ========================================================= */

test("A-O1: buildManualCacheKey ordena tipos y separa scopeId de entityId", () => {
  const base = buildManualCacheKey({
    context: "global",
    scopeId: null,
    day: DAY,
    manualTypes: ["top", "career", "shirt"],
  });

  /* Orden del request es irrelevante. */
  assert.equal(
    base,
    buildManualCacheKey({
      context: "global",
      scopeId: null,
      day: DAY,
      manualTypes: ["shirt", "top", "career"],
    }),
  );

  /* scopeId (ObjectId) entra a la clave; NO hay campo de
     entityId. */
  assert.equal(
    buildManualCacheKey({
      context: "club",
      scopeId: SCOPE_ID,
      day: DAY,
      manualTypes: ["top"],
    }),
    `club|${SCOPE_ID}|${DAY}|top`,
  );

  /* distinct scopes -> distinct keys. */
  assert.notEqual(
    buildManualCacheKey({
      context: "club",
      scopeId: SCOPE_ID,
      day: DAY,
      manualTypes: ["top"],
    }),
    buildManualCacheKey({
      context: "club",
      scopeId: SCOPE_ID_2,
      day: DAY,
      manualTypes: ["top"],
    }),
  );
});

/* =========================================================
   11. REGRESION: STORE ANTES DE LIBERAR IN-FLIGHT
   ========================================================= */

test("A-O1: peticion nueva en el mismo turno del completado encuentra la entrada", async () => {
  installStubs();
  freshState();

  const KEY = buildManualCacheKey({
    context: "global",
    scopeId: null,
    day: DAY,
    manualTypes: ["top"],
  });

  let releaseExecutor;

  const executorPromise = new Promise((resolve) => {
    releaseExecutor = resolve;
  });

  const RESULT = {
    results: { top: { ok: true } },
    complete: true,
    variantsSelected: 1,
    gamesReturned: 1,
  };

  const p1 = resolveManualBatch({ key: KEY, run: () => executorPromise });

  /* Peticion "nueva" encadenada al asentamiento del
     ejecutor: corre dentro del MISMO drenaje, justo cuando
     la ejecucion original termina. Nunca debe encontrar
     cache vacio SIN ejecucion pendiente. */
  const p2 = executorPromise.then(() =>
    resolveManualBatch({
      key: KEY,
      run: () => {
        throw new Error("re-ejecucion con cache e in-flight vacios");
      },
    }),
  );

  releaseExecutor(RESULT);

  const r1 = await p1;
  const r2 = await p2;

  assert.equal(r1.status, "miss");
  assert.equal(r2.status, "hit");

  /* Estado final: entrada guardada e in-flight liberado. */
  assert.ok(getCachedManualBatch(KEY), "entrada en cache");
  assert.equal(getInFlightManualBatch(KEY), null);
});

test("A-O1 regresion: NINGUNA reaccion del ejecutor deja cache vacio + in-flight vacio", async () => {
  resetManualContentCacheForTests();

  const KEY = buildManualCacheKey({
    context: "global",
    scopeId: null,
    day: DAY,
    manualTypes: ["top"],
  });

  const handlers = [];
  let isFulfilled = false;
  let fulfilledValue = null;

  /* Ejecutor controlado (thenable): registra cada
     suscripcion y, al cumplirse, despacha los handlers en
     orden de suscripcion (los tardios, asincronicamente,
     como una promesa real). */
  const executorThenable = {
    fulfill(value) {
      isFulfilled = true;
      fulfilledValue = value;

      for (const handler of handlers.splice(0)) {
        if (handler.onFulfilled) {
          handler.onFulfilled(value);
        }
      }
    },

    then(onFulfilled, onRejected) {
      const wrapped = (value) => {
        const result = onFulfilled(value);

        /* Despues de CADA reaccion: el estado prohibido
           (cache vacio + in-flight vacio) no debe existir
           cuando la ejecucion acabo con exito. Con el orden
           erroneo (release antes de store) la reaccion de
           limpieza deja exactamente ese estado y este
           assert falla. */
        const cacheVacio = getCachedManualBatch(KEY) === null;
        const sinInFlight = getInFlightManualBatch(KEY) === null;

        assert.ok(
          !(cacheVacio && sinInFlight),
          "VENTANA PROHIBIDA: cache vacio e in-flight vacio tras una reaccion del ejecutor",
        );

        return result;
      };

      if (isFulfilled) {
        queueMicrotask(() => wrapped(fulfilledValue));

        return;
      }

      handlers.push({ onFulfilled: wrapped, onRejected });
    },
  };

  const RESULT = {
    complete: true,
    variantsSelected: 1,
    gamesReturned: 1,
    /* storeManualBatch lee `results` para clonar: marca el
       momento exacto del STORE dentro del drenaje. */
    get results() {
      return { top: { ok: true } };
    },
  };

  const p1 = resolveManualBatch({ key: KEY, run: () => executorThenable });

  assert.ok(
    getInFlightManualBatch(KEY),
    "in-flight registrado con el ejecutor pendiente",
  );

  /* Cumplir el ejecutor dispara las reacciones en orden:
     con el fix, la unica reaccion es la del await del owner
     y el store ocurre en SU continuacion, ANTES del release
     (finally). Con el orden anterior, la reaccion de
     limpieza correria primero y dejaria el estado prohibido. */
  executorThenable.fulfill(RESULT);

  await p1;

  assert.ok(getCachedManualBatch(KEY), "entrada guardada al final");
  assert.equal(getInFlightManualBatch(KEY), null);
});
