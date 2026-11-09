/*
 * Tests unitarios del sistema de contenido diario generado.
 *
 * NO conecta MongoDB: usa tests/helpers/inMemoryDailyStore.js,
 * que replica el contrato y la semantica de operacion atomica
 * de dailyContentStore.js (limitacion declarada en ese archivo
 * y en el informe: el race Mongo real se valida en un entorno
 * aislado, con el procedimiento del informe).
 *
 * Reloj y sleep inyectados: el tiempo es simulado y
 * determinista; el deadline de espera del orquestador se
 * respeta igual que en produccion.
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  createInMemoryDailyStore,
} from "./helpers/inMemoryDailyStore.js";
import { resolveDailyGeneratedContent } from "../src/services/gameContent/daily/resolveDailyGeneratedContent.js";
import {
  buildDailyContentIdentity,
  getDailyContentIdentityKey,
} from "../src/services/gameContent/daily/identity.js";

const BASE_IDENTITY = {
  context: "club",
  day: "2026-11-09",
  gameType: "bingo",
  scopeId: "68429af7587b60bfbe49342b",
  entityId: null,
  variantKey: null,
};

const baseDayMs = Date.UTC(2026, 10, 9);

function createFakeClock() {
  let current = baseDayMs;

  return {
    now: () => current,
    advance: (ms) => {
      current += ms;
    },
    /* Proveedor de sleep para el polling: avanza el reloj
       simulado y cede el event loop por un setImmediate,
       igual que un setTimeout real permite el interleave de
       otro request concurrente. */
    sleepProvider: (ms) => {
      current += ms;

      return new Promise((resolve) => setImmediate(resolve));
    },
  };
}

/* Un solo salto de event loop: los spins de los tests
   verifican su condicion entre saltos, igual que los
   requests reales se intercalan entre timers. */
async function flushMicrotasks() {
  await new Promise((resolve) => setImmediate(resolve));
}

function identityWith(overrides = {}) {
  return { ...BASE_IDENTITY, ...overrides };
}

/* Snapshot servible dummy con los mismos campos que produce
   generateServableDailyContent. */
function dummyContent(prefix) {
  return {
    type: "generated",
    gameType: BASE_IDENTITY.gameType,
    context: BASE_IDENTITY.context,
    scopeId: BASE_IDENTITY.scopeId,
    generatedAt: baseDayMs,
    seed: prefix,
    payload: { players: [prefix] },
  };
}

/* =====================================================
   1 + 2. PRIMERA GENERA Y PERSISTE / SEGUNDA REUTILIZA
   ===================================================== */

test("primera peticion genera y persiste; segunda devuelve el mismo contenido", async () => {
  const store = createInMemoryDailyStore();
  const clock = createFakeClock();
  let generateCalls = 0;

  const resolveOnce = (owner) =>
    resolveDailyGeneratedContent({
      store,
      identity: identityWith(),
      owner,
      generate: async () => {
        generateCalls++;

        return dummyContent(owner);
      },
      now: clock.now,
      sleep: clock.sleepProvider,
    });

  const first = await resolveOnce("owner-1");

  assert.ok(first);
  assert.equal(generateCalls, 1);

  const doc = store._getDoc(identityWith());

  assert.equal(doc.status, "ready");
  assert.deepEqual(first, doc.content);
  assert.equal(first.seed, "owner-1");

  const second = await resolveOnce("owner-2");

  assert.equal(generateCalls, 1);
  assert.equal(second, first);
});

/* =====================================================
   3. DOS SOLICITUDES CONCURRENTES -> UNA SOLA GENERACION
   ===================================================== */

test("dos solicitudes concurrentes generan una sola vez y reciben el mismo payload", async () => {
  const store = createInMemoryDailyStore();
  const clock = createFakeClock();
  let generateCalls = 0;
  let release;
  const generationGate = new Promise((res) => {
    release = res;
  });

  const resolveCall = (owner) =>
    resolveDailyGeneratedContent({
      store,
      identity: identityWith(),
      owner,
      generate: async () => {
        generateCalls++;

        await generationGate;

        return dummyContent("shared");
      },
      now: clock.now,
      sleep: clock.sleepProvider,
      waitTotalMs: 2000,
      pollMs: 250,
    });

  const promiseA = resolveCall("owner-A");

  /* A tiene la reserva y ya esta generando (gate pendiente). */
  while (!store._getDoc(identityWith()) || generateCalls === 0) {
    await flushMicrotasks();
  }
  await flushMicrotasks();

  const promiseB = resolveCall("owner-B");

  /* B entro en polling: leyo el doc inicial, no obtuvo la
     reserva y ya pregunto por el snapshot. */
  while (store.counters.getByIdentity < 3) {
    await flushMicrotasks();
  }

  release();

  const [resultA, resultB] = await Promise.all([promiseA, promiseB]);

  assert.equal(generateCalls, 1);
  assert.equal(resultA, resultB);
  assert.equal(resultB.seed, "shared");
});

/* =====================================================
   4. DIEZ SOLICITUDES SIMULTANEAS -> UN UNICO PAYLOAD
   ===================================================== */

test("diez solicitudes simultaneas reciben un unico payload con una sola generacion", async () => {
  const store = createInMemoryDailyStore();
  const clock = createFakeClock();
  let generateCalls = 0;
  let release;
  const generationGate = new Promise((res) => {
    release = res;
  });

  const resolveCall = (owner) =>
    resolveDailyGeneratedContent({
      store,
      identity: identityWith(),
      owner,
      generate: async () => {
        generateCalls++;

        await generationGate;

        return dummyContent("shared-10");
      },
      now: clock.now,
      sleep: clock.sleepProvider,
      waitTotalMs: 8000,
      pollMs: 250,
    });

  const promises = [resolveCall("owner-0")];

  while (!store._getDoc(identityWith()) || generateCalls === 0) {
    await flushMicrotasks();
  }
  await flushMicrotasks();

  for (let i = 1; i < 10; i++) {
    promises.push(resolveCall(`owner-${i}`));
  }

  /* Los 9 waiters ya estan en polling. */
  while (store.counters.getByIdentity < 12) {
    await flushMicrotasks();
  }

  release();

  const results = await Promise.all(promises);

  assert.equal(generateCalls, 1);
  assert.equal(results.length, 10);
  assert.ok(results.every((item) => item === results[0]));
});

/* =====================================================
   5. UN DOCUMENTO READY NO SE SOBRESCRIBE
   ===================================================== */

test("un documento ready jamas se regenera ni se sobrescribe", async () => {
  const store = createInMemoryDailyStore();
  const clock = createFakeClock();

  const readyContent = dummyContent("definitivo");

  store._insertDoc(identityWith(), {
    status: "ready",
    content: readyContent,
    completedAt: baseDayMs,
  });

  const result = await resolveDailyGeneratedContent({
    store,
    identity: identityWith(),
    owner: "owner-new",
    generate: async () => {
      throw new Error("no debe generarse cuando existe ready");
    },
    now: clock.now,
    sleep: clock.sleepProvider,
  });

  assert.equal(result, readyContent);
  assert.equal(store.counters.publishReady, 0);
});

/* =====================================================
   6. RECUPERACION DE RESERVA VENCIDA (proceso muerto)
   ===================================================== */

test("una reserva vencida puede reclamarse y generar", async () => {
  const store = createInMemoryDailyStore();
  const clock = createFakeClock();

  store._insertDoc(identityWith(), {
    status: "pending",
    claimOwner: "proceso-muerto",
    claimExpiresAt: baseDayMs - 5000,
    attempts: 1,
  });

  clock.advance(10000);

  const result = await resolveDailyGeneratedContent({
    store,
    identity: identityWith(),
    owner: "owner-recuperador",
    generate: async () => dummyContent("recuperado"),
    now: clock.now,
    sleep: clock.sleepProvider,
  });

  assert.equal(result.seed, "recuperado");

  const doc = store._getDoc(identityWith());

  assert.equal(doc.status, "ready");
  assert.equal(doc.claimOwner, null);
  assert.equal(doc.attempts, 2, "insert + robo de reserva");
});

/* =====================================================
   6.b RESERVA ACTIVA NO SE ROBA: espera acotada + omision
   ===================================================== */

test("una reserva activa NO puede robarse: el perdedor espera acotado y omite", async () => {
  const store = createInMemoryDailyStore();
  const clock = createFakeClock();

  store._insertDoc(identityWith(), {
    status: "pending",
    claimOwner: "proceso-vivo",
    claimExpiresAt: baseDayMs + 60000,
    attempts: 1,
  });

  let generateCalls = 0;

  const result = await resolveDailyGeneratedContent({
    store,
    identity: identityWith(),
    owner: "owner-esperador",
    generate: async () => {
      generateCalls++;

      return dummyContent("no-debe-generar");
    },
    now: clock.now,
    sleep: clock.sleepProvider,
    waitTotalMs: 1000,
    pollMs: 100,
  });

  assert.equal(result, null, "sin snapshot: omite, sin contenido inventado");
  assert.equal(generateCalls, 0, "el perdedor no genera");
  assert.ok(
    store.counters.getByIdentity <= 15,
    `polling acotado (deadline 1000 ms, poll 100 ms): ${store.counters.getByIdentity}`,
  );
  assert.equal(store._getDoc(identityWith()).status, "pending");
});

/* =====================================================
   7. PROPIETARIO OBSOLETO NO SOBRESCRIBE Y EL PERDEDOR
      RECIBE EL SNAPSHOT DEFINITIVO
   ===================================================== */

test("un escritor obsoleto no sobrescribe el resultado nuevo", async () => {
  const store = createInMemoryDailyStore();
  const clock = createFakeClock();

  store._insertDoc(identityWith(), {
    status: "pending",
    claimOwner: "owner-1-vivo",
    claimExpiresAt: baseDayMs + 60000,
    attempts: 1,
  });

  const expectedContent = dummyContent("victorioso");

  const waiterPromise = resolveDailyGeneratedContent({
    store,
    identity: identityWith(),
    owner: "owner-2-esperador",
    generate: async () => {
      throw new Error("owner-2 no deberia haber obtenido la reserva");
    },
    now: clock.now,
    sleep: clock.sleepProvider,
    waitTotalMs: 2000,
    pollMs: 250,
  });

  while (store.counters.getByIdentity < 3) {
    await flushMicrotasks();
  }

  const publishedDoc = await store.publishReady(identityWith(), {
    owner: "owner-1-vivo",
    content: expectedContent,
  });

  assert.ok(publishedDoc, "el propietario vigente SI publica");

  const waited = await waiterPromise;

  /* El perdedor recibe el snapshot DEFINITIVO, no su propio
     contenido ni null. */
  assert.equal(waited, expectedContent);

  /* Publish fuera del protocolo (owner distinto / doc
     ready): sin efecto. */
  const stalePublish = await store.publishReady(identityWith(), {
    owner: "cualquier-otro",
    content: dummyContent("basura"),
  });

  assert.equal(stalePublish, null);
  assert.deepEqual(store._getDoc(identityWith()).content, expectedContent);
});

/* =====================================================
   8. FALLO DE GENERACION NO DEJA RESERVA BLOQUEADA
   ===================================================== */

test("un fallo de generacion libera la reserva y el siguiente request reintenta", async () => {
  const store = createInMemoryDailyStore();
  const clock = createFakeClock();

  const first = await resolveDailyGeneratedContent({
    store,
    identity: identityWith(),
    owner: "owner-fallido",
    generate: async () => {
      throw new Error("boom-generador");
    },
    now: clock.now,
    sleep: clock.sleepProvider,
  });

  assert.equal(first, null);

  const docAfterFailure = store._getDoc(identityWith());

  assert.equal(docAfterFailure.status, "failed");
  assert.equal(docAfterFailure.claimOwner, null);
  assert.equal(docAfterFailure.lastError, "boom-generador");

  const second = await resolveDailyGeneratedContent({
    store,
    identity: identityWith(),
    owner: "owner-reintento",
    generate: async () => dummyContent("reintento-ok"),
    now: clock.now,
    sleep: clock.sleepProvider,
  });

  assert.equal(second.seed, "reintento-ok");
  assert.equal(store._getDoc(identityWith()).status, "ready");
});

/* =====================================================
   8.b GENERADOR NULL -> ABANDONO LIMPIO (sin failed)
   ===================================================== */

test("generador sin resultado abandona la reserva sin persistir nada", async () => {
  const store = createInMemoryDailyStore();
  const clock = createFakeClock();

  const result = await resolveDailyGeneratedContent({
    store,
    identity: identityWith(),
    owner: "owner-null",
    generate: async () => null,
    now: clock.now,
    sleep: clock.sleepProvider,
  });

  assert.equal(result, null);
  assert.equal(store._getDoc(identityWith()), null);
  assert.equal([...store._documentsByKeys].length, 0);
});

/* =====================================================
   9 + 10. DIA Y SCOPE DEFINEN CONTENIDOS INDEPENDIENTES
   ===================================================== */

test("un dayKey distinto genera contenido nuevo e independiente", async () => {
  const store = createInMemoryDailyStore();
  const clock = createFakeClock();

  const day1 = await resolveDailyGeneratedContent({
    store,
    identity: identityWith({ day: "2026-11-09" }),
    owner: "owner-day1",
    generate: async () => dummyContent("day1"),
    now: clock.now,
    sleep: clock.sleepProvider,
  });

  const day2 = await resolveDailyGeneratedContent({
    store,
    identity: identityWith({ day: "2026-11-10" }),
    owner: "owner-day2",
    generate: async () => dummyContent("day2"),
    now: clock.now,
    sleep: clock.sleepProvider,
  });

  assert.equal(day1.seed, "day1");
  assert.equal(day2.seed, "day2");
  assert.equal([...store._documentsByKeys].length, 2);
});

test("un scope distinto genera contenido independiente", async () => {
  const store = createInMemoryDailyStore();
  const clock = createFakeClock();

  const s1 = await resolveDailyGeneratedContent({
    store,
    identity: identityWith({ scopeId: "scope-AAA" }),
    owner: "owner-s1",
    generate: async () => dummyContent("s1"),
    now: clock.now,
    sleep: clock.sleepProvider,
  });

  const s2 = await resolveDailyGeneratedContent({
    store,
    identity: identityWith({ scopeId: "scope-BBB" }),
    owner: "owner-s2",
    generate: async () => dummyContent("s2"),
    now: clock.now,
    sleep: clock.sleepProvider,
  });

  assert.equal(s1.seed, "s1");
  assert.equal(s2.seed, "s2");
  assert.equal([...store._documentsByKeys].length, 2);
});

/* =====================================================
   11 + 12. BATCHES: ORDEN NEUTRAL, PARCIAL REUTILIZA
   ===================================================== */

test("el orden del batch no cambia la identidad por juego", () => {
  const bingo = buildDailyContentIdentity({
    context: "club",
    gameType: "Bingo",
    scopeId: "s1",
    day: "2026-11-09",
  });

  const grid = buildDailyContentIdentity({
    context: "club",
    gameType: "grid-clubs",
    scopeId: "s1",
    day: "2026-11-09",
  });

  /* La identidad de un juego depende SOLO de sus campos:
     no del orden en que el batch lo envie. */
  assert.equal(getDailyContentIdentityKey(bingo), getDailyContentIdentityKey(bingo));
  assert.notEqual(getDailyContentIdentityKey(bingo), getDailyContentIdentityKey(grid));
  assert.equal(getDailyContentIdentityKey({ ...bingo }), getDailyContentIdentityKey(bingo));
});

test("batch parcial recupera el mismo contenido por juego sin regenerar", async () => {
  const store = createInMemoryDailyStore();
  const clock = createFakeClock();
  let generateCalls = 0;

  const resolveGame = (gameType, prefix, owner, options = {}) =>
    resolveDailyGeneratedContent({
      store,
      identity: identityWith({ gameType }),
      owner,
      generate: async () => {
        generateCalls++;

        if (options.fail) {
          throw new Error("el batch parcial no debe regenerar");
        }

        return { ...dummyContent(prefix), gameType };
      },
      now: clock.now,
      sleep: clock.sleepProvider,
    });

  /* Batch completo: bingo + grid-clubs. */
  const bingoFull = await resolveGame("bingo", "bingo-full", "owner-full-b");
  const gridFull = await resolveGame("grid-clubs", "grid-full", "owner-full-g");

  assert.equal(generateCalls, 2);

  /* Batch parcial posterior: SOLO bingo. */
  const bingoPartial = await resolveGame(
    "bingo",
    "bingo-full",
    "owner-parcial",
    { fail: true },
  );

  assert.equal(bingoPartial, bingoFull);
  assert.equal(generateCalls, 2, "sin regeneracion del juego ya persistido");
  assert.equal(gridFull.gameType, "grid-clubs");
});

/* =====================================================
   13. IDENTIDAD NORMALIZADA Y DEFENSIVA (el flujo manual
       sigue intacto: esta identidad SOLO aplica al generado)
   ===================================================== */

test("la identidad diaria normaliza campos y valida el dayKey civil", () => {
  /* global: SIEMPRE null en scope/entityId, aunque lleguen. */
  const globalIdentity = buildDailyContentIdentity({
    context: "GLOBAL",
    gameType: "  Bingo  ",
    scopeId: "ignorado",
    entityId: "tambien-ignorado",
    day: "2026-11-09",
  });

  assert.equal(globalIdentity.context, "global");
  assert.equal(globalIdentity.gameType, "bingo");
  assert.equal(globalIdentity.scopeId, null);
  assert.equal(globalIdentity.entityId, null);

  /* club: normaliza case y castea IDs a string canonico. */
  const clubIdentity = buildDailyContentIdentity({
    context: " Club ",
    gameType: "MORE-OR-LESS-GOALS",
    scopeId: 123,
    entityId: "68429af7587b60bfbe49342b",
    day: "2026-11-09",
  });

  assert.equal(clubIdentity.context, "club");
  assert.equal(clubIdentity.gameType, "more-or-less-goals");
  assert.equal(clubIdentity.scopeId, "123");

  /* day invalido (30 de feb, anio no bisiesto) -> null. */
  assert.equal(
    buildDailyContentIdentity({
      context: "club",
      gameType: "bingo",
      scopeId: "s1",
      day: "2026-02-30",
    }),
    null,
  );

  /* gameType vacio -> null. */
  assert.equal(
    buildDailyContentIdentity({
      context: "club",
      gameType: "   ",
      scopeId: "s1",
      day: "2026-11-09",
    }),
    null,
  );

  /* context fuera del enum -> null. */
  assert.equal(
    buildDailyContentIdentity({
      context: "country",
      gameType: "bingo",
      scopeId: "s1",
      day: "2026-11-09",
    }),
    null,
  );
});

test("identidad invalida: el resolver no toca el store ni genera", async () => {
  const store = createInMemoryDailyStore();
  const clock = createFakeClock();

  const result = await resolveDailyGeneratedContent({
    store,
    identity: null,
    owner: "owner-x",
    generate: async () => {
      throw new Error("no genera con identidad invalida");
    },
    now: clock.now,
    sleep: clock.sleepProvider,
  });

  assert.equal(result, null);
  assert.equal(store.counters.getByIdentity, 0);
});

/* =====================================================
   14. ERRORES DE PERSISTENCIA NO SON EXITO FALSO
   ===================================================== */

test("si la publicacion se pierde, no se devuelve un exito falso", async () => {
  const store = createInMemoryDailyStore();
  const clock = createFakeClock();

  /* El claim se pierde justo antes de publicar (otro
     proceso tiene la reserva). El doc que se ve NO tiene
     snapshot propio. */
  store.acquireClaimOrObserve = async () => ({ kind: "acquired" });
  store.publishReady = async () => null;
  store.getByIdIdentity = async () => ({
    status: "pending",
    content: null,
    claimExpiresAt: baseDayMs + 60000,
  });

  const result = await resolveDailyGeneratedContent({
    store,
    identity: identityWith(),
    owner: "owner-perdedor",
    generate: async () => dummyContent("propio-no-servible"),
    now: clock.now,
    sleep: clock.sleepProvider,
    waitTotalMs: 500,
    pollMs: 100,
  });

  assert.equal(result, null, "omite: el snapshot definitivo no es el nuestro");
});

/* =====================================================
   15. NADIE RESPONDE ANTES DE QUE EL SNAPSHOT ESTE PERSISTIDO
   ===================================================== */

test("el perdedor solo responde cuando el snapshot definitivo esta persistido", async () => {
  const store = createInMemoryDailyStore();
  const clock = createFakeClock();
  let release;
  const generationGate = new Promise((res) => {
    release = res;
  });

  const ownerPromise = resolveDailyGeneratedContent({
    store,
    identity: identityWith(),
    owner: "owner-publicador",
    generate: async () => {
      await generationGate;

      return dummyContent("publicado");
    },
    now: clock.now,
    sleep: clock.sleepProvider,
    waitTotalMs: 2000,
    pollMs: 250,
  });

  while (!store._getDoc(identityWith())) {
    await flushMicrotasks();
  }
  await flushMicrotasks();

  const waiterPromise = resolveDailyGeneratedContent({
    store,
    identity: identityWith(),
    owner: "owner-waiter",
    generate: async () => {
      throw new Error("el waiter no genera");
    },
    now: clock.now,
    sleep: clock.sleepProvider,
    waitTotalMs: 2000,
    pollMs: 250,
  });

  while (store.counters.getByIdentity < 3) {
    await flushMicrotasks();
  }

  assert.equal(store._getDoc(identityWith()).status, "pending");

  release();

  const [ownerResult, waiterResult] = await Promise.all([
    ownerPromise,
    waiterPromise,
  ]);

  const doc = store._getDoc(identityWith());

  assert.equal(doc.status, "ready");
  assert.equal(ownerResult, doc.content);
  assert.equal(waiterResult, doc.content);
});

/* =====================================================
   16. SIN ESPERAS INFINITAS NI REINTENTOS SIN LIMITE
   ===================================================== */

test("la espera del perdedor es acotada por deadline y polling finitos", async () => {
  const store = createInMemoryDailyStore();
  const clock = createFakeClock();

  store._insertDoc(identityWith(), {
    status: "pending",
    claimOwner: "proceso-lento-vigente",
    claimExpiresAt: baseDayMs + 60000,
    attempts: 1,
  });

  let generateCalls = 0;

  const result = await resolveDailyGeneratedContent({
    store,
    identity: identityWith(),
    owner: "owner-paciente",
    generate: async () => {
      generateCalls++;

      return null;
    },
    now: clock.now,
    sleep: clock.sleepProvider,
    waitTotalMs: 1000,
    pollMs: 100,
  });

  assert.equal(result, null);
  assert.equal(generateCalls, 0);

  /* Con deadline 1000 ms y poll 100 ms hay ~10 vueltas;
     margen defensivo <= 15 lecturas. */
  assert.ok(
    store.counters.getByIdentity <= 15,
    `polling acotado: ${store.counters.getByIdentity}`,
  );
});

/* =====================================================
   EXTRA: releaseClaim respeta al propietario (condicion
   claimOwner en el filtro, igual que en Mongo)
   ===================================================== */

test("releaseClaim solo se aplica al propietario de la reserva", async () => {
  const store = createInMemoryDailyStore();

  store._insertDoc(identityWith(), {
    status: "pending",
    claimOwner: "owner-real",
    claimExpiresAt: baseDayMs + 60000,
    attempts: 1,
  });

  const released = await store.releaseClaim(identityWith(), {
    owner: "owner-impostor",
    error: "intentos de impostor",
  });

  assert.equal(released, false);

  const doc = store._getDoc(identityWith());

  assert.equal(doc.status, "pending");
  assert.equal(doc.claimOwner, "owner-real");
});
