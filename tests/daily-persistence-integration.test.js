/*
 * Tests de integracion controlador + store REAL (con stubs
 * in-memory de las statics de Mongoose, sin conectar MongoDB).
 *
 * Cubre:
 *   - E11000 de upserts concurrentes (observa ganador, no
 *     genera dos veces, no falla la generacion).
 *   - Completitud del batch: 200 completo / 503 transitorio
 *     no cacheable / ausencia determinista como batch parcial.
 *   - Contrato manual preservado.
 *   - Snapshots listos devueltos exactamente como se
 *     persistieron.
 *
 * El race multiproceso real con MongoDB requiere validacion
 * en un Mongo aislado (limitacion declarada en el informe).
 */
import test from "node:test";
import assert from "node:assert/strict";

import GameContentDay from "../src/models/GameContentDay.js";
import GameContent from "../src/models/GameContent.js";
import { installGameContentDayHarness } from "./helpers/gameContentDayHarness.js";
import {
  buildDailyContentIdentity,
} from "../src/services/gameContent/daily/identity.js";

/* Timing reducido para las esperas del controlador. */
process.env.CONTENT_DAY_WINDOW_PAST_DAYS = "400";
process.env.CONTENT_DAY_WINDOW_FUTURE_DAYS = "400";
process.env.DAILY_CONTENT_WAIT_TOTAL_MS = "500";
process.env.DAILY_CONTENT_POLL_MS = "100";

const { resolveBatchGameContent, findRecoveringDailyGames } = await import(
  "../src/controllers/gameContentController.js"
);

const { getDailyContentStore } = await import(
  "../src/services/gameContent/daily/dailyContentStore.js"
);

const DAY = "2026-11-09";
const SCOPE_ID = "68429af7587b60bfbe49342b";

const harness = installGameContentDayHarness();

/* Stub del modelo de contenido administrado (reglas
   manuales intactas: el controller consulta, selecciona
   y responde igual). */
let manualDocs = [];

GameContent.find = () => ({
  sort: () => ({
    lean: async () => manualDocs,
  }),
});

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

/* MISMA forma que construye el controlador: en context club
   la identity incluye entityId (objectEntityId del query). */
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

function waitMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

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
}

/* =========================================================
   A. STORE REAL + E11000 DE UPSERTS CONCURRENTES
   ========================================================= */

test("E11000: upsert perdido observa al ganador pending y no falla", async () => {
  resetHarness();
  harness.duplicateUpserts(1);

  const store = getDailyContentStore();

  const observation = await store.acquireClaimOrObserve(bingoIdentity, {
    owner: "perdedor-E11000",
    leaseUntil: new Date(Date.now() + 60000),
    now: Date.now(),
  });

  /* El ganador-race inserto su claim: se LEE (read-after-
     conflicto), sin excepcion y sin marcar fallo de generacion. */
  assert.equal(observation.kind, "busy");

  const doc = harness._docs.get(identityKeyFor(bingoIdentity));

  assert.equal(doc.status, "pending");
  assert.equal(doc.claimOwner, "winner-race");
  assert.equal(doc.attempts, 1, "una sola generacion en curso");
});

test("E11000: si el ganador ya publico, se observa el snapshot ready", async () => {
  resetHarness();
  harness.duplicateUpserts(1);

  const store = getDailyContentStore();

  await store.acquireClaimOrObserve(bingoIdentity, {
    owner: "perdedor-E11000",
    leaseUntil: new Date(Date.now() + 60000),
    now: Date.now(),
  });

  /* El ganador publica su snapshot mientras perdedor espera. */
  const winningSnapshot = snapshotFor("bingo", "ganador");

  harness.markReady(identityKeyFor(bingoIdentity), winningSnapshot);

  const second = await store.acquireClaimOrObserve(bingoIdentity, {
    owner: "perdedor-E11000-2",
    leaseUntil: new Date(Date.now() + 60000),
    now: Date.now(),
  });

  assert.equal(second.kind, "ready");
  assert.deepEqual(second.doc.content, winningSnapshot);
});

test("E11000: errores Mongo que NO son duplicate key se relanzan", async () => {
  resetHarness();

  const store = getDailyContentStore();

  const previous = GameContentDay.findOneAndUpdate;

  /* Stub con la MISMA forma que la Query de Mongoose:
     findOneAndUpdate(filter, update, opts) -> { lean() } */
  GameContentDay.findOneAndUpdate = () => ({
    lean: async () => {
      const error = new Error("query timing out");

      error.name = "MongoServerError";
      error.code = 89;

      throw error;
    },
  });

  await assert.rejects(
    store.acquireClaimOrObserve(bingoIdentity, {
      owner: "owner-x",
      leaseUntil: new Date(Date.now() + 60000),
      now: Date.now(),
    }),
    (error) => error.code === 89,
  );

  GameContentDay.findOneAndUpdate = previous;
});

/* =========================================================
   B. CLASIFICACION findRecoveringDailyGames
   ========================================================= */

test("clasifica pending/failed como transient y omite ready/ausente/sin identidad", async () => {
  const store = {
    getByIdentity: async (identity) => {
      if (identity.gameType === "bingo") {
        return { status: "pending", claimOwner: "otro", claimExpiresAt: new Date(Date.now() + 5000) };
      }

      if (identity.gameType === "grid-clubs") {
        return { status: "failed", lastError: "boom" };
      }

      if (identity.gameType === "top") {
        return { status: "ready", content: snapshotFor("top", "t") };
      }

      return null;
    },
  };

  const identitiesByGameType = {
    bingo: bingoIdentity,
    "grid-clubs": gridIdentity,
    top: { ...gridIdentity, gameType: "top" },
  };

  const recovering = await findRecoveringDailyGames({
    store,
    identitiesByGameType,
    missingTypes: ["bingo", "grid-clubs", "top", "top-inexistente"],
  });

  assert.deepEqual(recovering.sort(), ["bingo", "grid-clubs"]);
});

/* =========================================================
   C. CONTROLADOR: BATCH COMPLETO Y ORDEN NEUTRAL
   ========================================================= */

test("batch completo: 200 con ETag/version y snapshots EXACTAMENTE los persistidos", async () => {
  resetHarness();

  const bingoSnapshot = snapshotFor("bingo", "bingo-full");
  const gridSnapshot = snapshotFor("grid-clubs", "grid-full");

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

  const res = await runBatch([
    { gameType: "bingo", source: "generated" },
    { gameType: "grid-clubs", source: "generated" },
  ]);

  assert.equal(res.statusCode, 200);
  assert.equal(res.headers.ETag, `"${DAY}"`);
  assert.equal(res.body.version, DAY);
  assert.deepEqual(res.body.data.bingo, bingoSnapshot);
  assert.deepEqual(res.body.data["grid-clubs"], gridSnapshot);
  assert.equal(
    Object.keys(res.body.data).length,
    2,
    "los dos juegos solicitados estaban && persistidos",
  );
});

test("cambiar el orden del batch devuelve identico contenido por juego", async () => {
  resetHarness();

  const bingoSnapshot = snapshotFor("bingo", "bingo-order");
  const gridSnapshot = snapshotFor("grid-clubs", "grid-order");

  harness.seed(identityKeyFor(bingoIdentity), {
    status: "ready",
    content: bingoSnapshot,
  });
  harness.seed(identityKeyFor(gridIdentity), {
    status: "ready",
    content: gridSnapshot,
  });

  const resA = await runBatch([
    { gameType: "bingo", source: "generated" },
    { gameType: "grid-clubs", source: "generated" },
  ]);

  const resB = await runBatch([
    { gameType: "grid-clubs", source: "generated" },
    { gameType: "bingo", source: "generated" },
  ]);

  assert.equal(resA.statusCode, 200);
  assert.equal(resB.statusCode, 200);
  assert.deepEqual(resA.body.data, resB.body.data);
});

/* =========================================================
   D. CONTROLADOR: PENDIENTE -> 503 -> SNAPSHOT PUESTO ->
      PROXIMO REQUEST 200 (igual batch para todos)
   ========================================================= */

test("generacion pendiente: 503 no cacheable; el timeout del perdedor NO la cachea; luego 200 completo", async () => {
  resetHarness();

  /* Otro proceso tiene la reserva vigente. */
  harness.seed(identityKeyFor(bingoIdentity), {
    status: "pending",
    claimOwner: "owner-in-flight",
    claimExpiresAt: new Date(Date.now() + 60000),
    attempts: 1,
  });

  const res503 = await runBatch([
    { gameType: "bingo", source: "generated" },
  ]);

  assert.equal(res503.statusCode, 503);
  assert.equal(res503.headers["Cache-Control"], "no-store");
  assert.deepEqual(res503.body.pendingGames, ["bingo"]);
  assert.equal(res503.body.version, undefined, "503 no es contenido definitivo");
  assert.equal(res503.headers.ETag, undefined, "503 sin ETag: el worker no cachea origin.ok=false");

  const docAfter503 = harness._docs.get(identityKeyFor(bingoIdentity));

  assert.equal(docAfter503.claimOwner, "owner-in-flight");
  assert.equal(docAfter503.attempts, 1, "NINGUNA segunda generacion por el perdedor");

  /* El generador (otro proceso) termina y publica luego del
     timeout: el siguiente request recibe snapshot definitivo. */
  harness.markReady(identityKeyFor(bingoIdentity), snapshotFor("bingo", "tardio"));

  const res200 = await runBatch([
    { gameType: "bingo", source: "generated" },
  ]);

  assert.equal(res200.statusCode, 200);
  assert.equal(res200.body.version, DAY);
  assert.equal(res200.body.data.bingo.seed, "tardio");
});

test("E11000 fin a fin: request perdedor devuelve 503 y luego el 200 del snapshot del ganador", async () => {
  resetHarness();
  harness.duplicateUpserts(1);

  const resFirst = await runBatch([
    { gameType: "bingo", source: "generated" },
  ]);

  /* El upsert perdio la carrera: el claim es del ganador-race, el
     request NO genero ni persisto su propio contenido. */
  assert.equal(resFirst.statusCode, 503);
  assert.equal(resFirst.headers["Cache-Control"], "no-store");
  assert.equal(resFirst.headers.ETag, undefined);

  const doc = harness._docs.get(identityKeyFor(bingoIdentity));

  assert.equal(doc.claimOwner, "winner-race");
  assert.equal(doc.attempts, 1);

  harness.markReady(identityKeyFor(bingoIdentity), snapshotFor("bingo", "winner-race"));

  const resSecond = await runBatch([
    { gameType: "bingo", source: "generated" },
  ]);

  assert.equal(resSecond.statusCode, 200);
  assert.equal(resSecond.body.data.bingo.seed, "winner-race");
});

/* =========================================================
   E. CONTROLADOR: AUSENCIA DETERMINISTA + FLUJO MANUAL
   ========================================================= */

test("generated sin generador registrado: NUNCA 200 parcial -> error no cacheable", async () => {
  resetHarness();

  /* bingo listo + gameType sin backend generador. El
     generador devuelve null -> abandono limpio -> SIN
     documento para la clave de ese juego. La ausencia del
     documento NO implica opcionalidad: generated solicitado
     es obligatorio -> error no cacheable. */
  harness.seed(identityKeyFor(bingoIdentity), {
    status: "ready",
    content: snapshotFor("bingo", "bingo-listo"),
  });

  const res = await runBatch([
    { gameType: "bingo", source: "generated" },
    { gameType: "juego-inexistente-backend", source: "generated" },
  ]);

  /* Sin generacion en curso conocida (sin doc) -> 500. */
  assert.equal(res.statusCode, 500);
  assert.equal(res.headers["Cache-Control"], "no-store");
  assert.equal(res.headers.ETag, undefined, "sin ETag: no hay version definitiva");
  assert.equal(res.body.version, undefined);
  assert.deepEqual(res.body.missingGames, ["juego-inexistente-backend"]);
  assert.equal(res.body.data, undefined, "NINGUN data de exito en errores de completitud");
});

test("generador que devuelve null tras abandonar la reserva: NUNCA 200 parcial", async () => {
  /* Caso equivalente en estado final al anterior: generacion
     cuya reserva se abandona deja la clave SIN documento. El
     gate no puede distinguir "sin generador" de "generador
     null": ambos generan NO 200 (mismo camino e2e). */

  /* Estado e2e real tras abandono: acquire + generate null +
     abandonClaim borraron el doc. Se emula el estado
     POSTERIOR en el harness: la clave no existe. El request
     re-adquiere el claim, el generador real del gameType
     conocido produce contenido... Para evitar depender del
     generador real, se usa el mismo gameType desconocido:
     su generador (null) deja la clave sin documento en el
     MISMO camino (acquire -> generate(null) -> abandon). */
  resetHarness();

  const res = await runBatch([
    { gameType: "juego-inexistente-backend", source: "generated" },
  ]);

  assert.ok(
    res.statusCode === 500 || res.statusCode === 503,
    "error no cacheable, NUNCA 200 parcial",
  );
  assert.equal(res.headers["Cache-Control"], "no-store");
  assert.equal(res.headers.ETag, undefined);
  assert.equal(res.body.version, undefined);
});

test("batch solo manual sin documentos admin: 200 con data vacia (flujo manual preservado)", async () => {
  resetHarness();
  manualDocs = [];

  const res = await runBatch([
    { gameType: "shirt", source: "manual" },
  ]);

  assert.equal(res.statusCode, 200);
  assert.equal(res.headers.ETag, `"${DAY}"`);
  assert.deepEqual(res.body.data, {});
  assert.equal(res.body.version, DAY);
});

test("mix manual + generated: el flujo manual consulta sin alterar el generado", async () => {
  resetHarness();
  manualDocs = [];

  harness.seed(identityKeyFor(bingoIdentity), {
    status: "ready",
    content: snapshotFor("bingo", "mix"),
  });

  const res = await runBatch([
    { gameType: "shirt", source: "manual" },
    { gameType: "bingo", source: "generated" },
  ]);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.data.shirt, undefined, "sin admin docs: ausencia legitima del manual");
  assert.equal(res.body.data.bingo.seed, "mix");
});

/* =========================================================
   E2. COMPLETITUD DEFINITIVA: NINGUN generated AUSENTE
       PRODUCE HTTP 200 (la ausencia de documento NO es
       opcionalidad; findRecoveringDailyGames SOLO informa)
   ========================================================= */

test("dos generated solicitados: uno ready y otro pending -> 503 no cacheable", async () => {
  resetHarness();

  harness.seed(identityKeyFor(bingoIdentity), {
    status: "ready",
    content: snapshotFor("bingo", "bingo-ready"),
  });
  /* Reserva ACTIVA de otro proceso para grid-clubs. */
  harness.seed(identityKeyFor(gridIdentity), {
    status: "pending",
    claimOwner: "owner-in-flight",
    claimExpiresAt: new Date(Date.now() + 60000),
    attempts: 1,
  });

  const res = await runBatch([
    { gameType: "bingo", source: "generated" },
    { gameType: "grid-clubs", source: "generated" },
  ]);

  assert.equal(res.statusCode, 503);
  assert.equal(res.headers["Cache-Control"], "no-store");
  assert.equal(res.headers.ETag, undefined, "sin ETag de version definitiva");
  assert.equal(res.body.version, undefined);
  assert.deepEqual(res.body.pendingGames, ["grid-clubs"]);
  assert.equal(res.body.data, undefined, "NINGUN body de exito: no hay 'data' parcial");
});

test("dos generated solicitados: uno ready y otro failed -> error no cacheable", async () => {
  resetHarness();

  harness.seed(identityKeyFor(bingoIdentity), {
    status: "ready",
    content: snapshotFor("bingo", "bingo-ready"),
  });
  /* failed de un intento previo. La carrera real: OTRO
     proceso borra el failed y toma reserva ANTES de que
     este request la reclame; emulada con un parche one-shot
     del store (delete + reclaim activo), sin invocar el
     generador real de grid-clubs. */
  harness.seed(identityKeyFor(gridIdentity), {
    status: "failed",
    lastError: "boom-previo",
  });

  /* getDailyContentStore() es una fabrica por-request: la
     carrera se emula en la operacion Mongoose SUBYACENTE
     (compartida por todas las instancias del store). */
  const originalFindOneAndDelete = GameContentDay.findOneAndDelete;
  let oneShotDone = false;

  GameContentDay.findOneAndDelete = async (filter) => {
    const deleted = await originalFindOneAndDelete(filter);

    if (deleted?.status === "failed" && !oneShotDone) {
      oneShotDone = true;

      /* El ganador de la carrera: borra el failed y toma una
         reserva ACTIVA inmediatamente despues. */
      harness.seed(identityKeyFor(gridIdentity), {
        status: "pending",
        claimOwner: "owner-recuperador",
        claimExpiresAt: new Date(Date.now() + 60000),
        attempts: 2,
      });
    }

    return deleted;
  };

  try {
    const res = await runBatch([
      { gameType: "bingo", source: "generated" },
      { gameType: "grid-clubs", source: "generated" },
    ]);

    assert.equal(res.statusCode, 503);
    assert.equal(res.headers["Cache-Control"], "no-store");
    assert.equal(res.headers.ETag, undefined);
    assert.equal(res.body.version, undefined);
    assert.deepEqual(res.body.pendingGames, ["grid-clubs"]);

    /* El generador de este request NUNCA corrio: el claim
       es del proceso recuperador. */
    const doc = harness._docs.get(identityKeyFor(gridIdentity));
    assert.equal(doc.claimOwner, "owner-recuperador");
  } finally {
    GameContentDay.findOneAndDelete = originalFindOneAndDelete;
  }
});

test("dos generated solicitados: uno ready y otro SIN documento (reserva abandonada) -> 500 no cacheable", async () => {
  /* Solo bingo tiene documento (ready). El segundo juego no
     tiene documento y su generacion en vuelo no existe: el
     gate NO acepta 200 parcial. Estado logrado e2e con
     generador null (mismo camino que abandono de reserva):
     acquire -> generate() null -> abandon -> sin doc. */
  resetHarness();

  harness.seed(identityKeyFor(bingoIdentity), {
    status: "ready",
    content: snapshotFor("bingo", "bingo-ready"),
  });

  const res = await runBatch([
    { gameType: "bingo", source: "generated" },
    { gameType: "juego-inexistente-backend", source: "generated" },
  ]);

  assert.equal(res.statusCode, 500);
  assert.equal(res.headers["Cache-Control"], "no-store");
  assert.equal(res.headers.ETag, undefined);
  assert.equal(res.body.version, undefined);
  assert.deepEqual(res.body.missingGames, ["juego-inexistente-backend"]);
});

test("identidad invalida de un generated solicitado -> error no cacheable (sin 200 parcial)", async () => {
  /* generatedGames con day invalido: la identity es null y
     el resolver no toca el store; el resultado NO esta en
     results -> el gate responde error. La opcionalidad por
     identity ausente no existe. */
  resetHarness();

  const res = await runBatch(
    [{ gameType: "bingo", source: "generated" }],
    { day: "2026-02-30" },
  );

  /* El controlador ya rechaza dayKey invalido antes del
     gate (isCalendarDayKey): cualquier respuesta es un
     error no cacheable, JAMAS un 200 con la version. */
  assert.notEqual(res.statusCode, 200);
  assert.equal(res.headers.ETag, undefined);
});

/* =========================================================
   F. GameContentDay: INDICE UNICO DECLARADO
   ========================================================= */

test("el schema declara el indice unico daily_content_identity_unique", () => {
  const indexes = GameContentDay.schema.indexes();

  const uniqueIndex = indexes.find(
    ([fields, options]) =>
      options?.unique === true &&
      options?.name === "daily_content_identity_unique" &&
      "context" in fields &&
      "day" in fields &&
      "gameType" in fields &&
      "scopeId" in fields &&
      "entityId" in fields &&
      "variantKey" in fields,
  );

  assert.ok(uniqueIndex, "indice unico de identidad diaria presente en el schema");
});
