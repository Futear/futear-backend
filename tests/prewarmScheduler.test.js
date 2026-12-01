/**
 * Tests del scheduler de pre-generacion diaria (Etapa B) —
 * SIN MongoDB real, SIN peticiones HTTP externas y SIN
 * generacion de contenido:
 *
 *   - fetch y reloj son INYECTADOS (convencion del repo:
 *     helpers inyectables). El fetch falso responde el
 *     manifiesto y el batch; el reloj fijo es un instante
 *     UTC cuya civil en America/Argentina/Buenos_Aires
 *     (UTC-3 fijo, sin DST) es conocida.
 *   - isDbReady inyectado: nunca toca mongoose real.
 *
 * Cubre:
 *   - Desactivado por defecto (PREWARM_ENABLED != "true").
 *   - 23:30 BA -> target = manana; URL del batch correcta
 *     (127.0.0.1, puerto real, day, 8 games generated).
 *   - 00:05 BA -> target = HOY: el MISMO targetDay que
 *     fijaria la corrida de las 23:30 del dia anterior, sin
 *     recalcular manana tras la medianoche.
 *   - Reinicio del proceso (sesion nueva en catch-up) y
 *     ventana acotada hasta las 06:00 con tope de intentos.
 *   - Exito completo (200 + version + 8 juegos) y sin
 *     peticiones posteriores al exito.
 *   - Reintentos por 503, 500, error de red, timeout y
 *     respuesta incompleta.
 *   - Ausencia de ejecuciones solapadas dentro del proceso.
 *   - Limites por TIEMPO (ventana nocturna hasta 00:10 y
 *     catch-up hasta 06:00), no solo por intentos.
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  PREWARM_CATCHUP_MAX_ATTEMPTS,
  PREWARM_EVENING_END_MINUTES,
  addDaysToDayKey,
  buildBatchUrl,
  computeDesiredSession,
  createPrewarmScheduler,
  getCivilNow,
  isBatchResponseComplete,
  startPrewarmScheduler,
} from "../src/scheduler/prewarmScheduler.js";

/* =========================================================
   FIXTURES
========================================================= */

const TZ = "America/Argentina/Buenos_Aires";

/* Civil BA (UTC-3 fijo):
   2026-11-14T02:30:00Z === 2026-11-13 23:30 BA */
const AT_2330 = Date.parse("2026-11-14T02:30:00Z");
const AT_2335 = Date.parse("2026-11-14T02:35:00Z");
const AT_2305_NEXT = Date.parse("2026-11-14T03:05:00Z"); // 00:05 BA del 14
const AT_0010_NEXT = Date.parse("2026-11-14T03:10:00Z"); // 00:10 BA del 14
const AT_0200_NEXT = Date.parse("2026-11-14T05:00:00Z"); // 02:00 BA del 14
const AT_1200_NEXT = Date.parse("2026-11-14T15:00:00Z"); // 12:00 BA del 14
const AT_2330_NEXT_NIGHT = Date.parse("2026-11-15T02:30:00Z"); // 23:30 BA del 14

const TARGET_DAY = "2026-11-14";

const GLOBAL_GAMES = [
  "team-elite",
  "team-conmebol",
  "team-uefa",
  "more-or-less-goals",
  "more-or-less-matches",
  "grid-clubs",
  "grid-mixed",
  "bingo",
];

const MANIFEST = {
  scopes: [
    {
      slug: "global",
      context: "global",
      scopeId: null,
      entityId: null,
      games: GLOBAL_GAMES.map((gameType) => ({
        gameType,
        source: "generated",
      })),
    },
  ],
};

function batchOkBody(day) {
  const data = {};

  for (const gameType of GLOBAL_GAMES) {
    data[gameType] = { prepared: true };
  }

  return { version: day, data };
}

/* =========================================================
   HELPERS DE DOBLE
========================================================= */

function createEnv(extra = {}) {
  return {
    PREWARM_ENABLED: "true",
    FRONTEND_BASE_URL: "https://frontend.example",
    PREWARM_TIMEZONE: TZ,
    ...extra,
  };
}

/* fetch falso:
   - manifest -> MANIFEST (o lo configurado)
   - batch -> segun mode: "ok" | { status } | "throw" | "hang" */
function createFetchMock({ manifest = MANIFEST, batch = "ok" } = {}) {
  const calls = [];

  let pendingManifestRelease = null;

  const impl = async (url, opts = {}) => {
    calls.push({ url, opts });

    if (url.includes("/api/daily-content-manifest")) {
      if (manifest === "throw") {
        throw new Error("manifest unreachable");
      }

      if (manifest === "hang") {
        return new Promise((resolve, reject) => {
          pendingManifestRelease = () =>
            resolve({ ok: true, status: 200, json: async () => MANIFEST });

          if (opts.signal) {
            opts.signal.addEventListener("abort", () => {
              const err = new Error("aborted");

              err.name = "AbortError";
              reject(err);
            });
          }
        });
      }

      return { ok: true, status: 200, json: async () => manifest };
    }

    if (batch === "throw") {
      throw new Error("ECONNREFUSED");
    }

    if (batch === "hang") {
      return new Promise((resolve, reject) => {
        opts.signal.addEventListener("abort", () => {
          const err = new Error("aborted");

          err.name = "AbortError";
          reject(err);
        });
      });
    }

    const status = typeof batch === "object" && batch.status
      ? batch.status
      : 200;
    const body = typeof batch === "object" && batch.json
      ? batch.json
      : batchOkBody(TARGET_DAY);

    return { ok: status === 200, status, json: async () => body };
  };

  return {
    impl,
    calls,
    releaseManifest: () => pendingManifestRelease?.(),
  };
}

function createScheduler({
  startMs = AT_2330,
  env,
  fetch,
  batchTimeoutMs = 50,
  manifestTimeoutMs = 50,
  isDbReady = () => true,
} = {}) {
  let currentMs = startMs;

  const scheduler = createPrewarmScheduler({
    env: createEnv(env),
    port: 5000,
    fetchImpl: fetch?.impl ?? createFetchMock().impl,
    now: () => new Date(currentMs),
    isDbReady,
    log: () => {},
    manifestTimeoutMs,
    batchTimeoutMs,
  });

  return {
    scheduler,
    setTime: (ms) => {
      currentMs = ms;
    },
    getMs: () => currentMs,
  };
}

/* =========================================================
   TIEMPO CIVIL
========================================================= */

test("getCivilNow: 2026-11-14T02:30Z es 23:30 civil BA del 13", () => {
  const civil = getCivilNow(TZ, new Date(AT_2330));

  assert.equal(civil.dayKey, "2026-11-13");
  assert.equal(civil.minutesOfDay, 23 * 60 + 30);
});

test("addDaysToDayKey: aritmetica civil entre meses y anios", () => {
  assert.equal(addDaysToDayKey("2026-11-13", 1), "2026-11-14");
  assert.equal(addDaysToDayKey("2026-12-31", 1), "2027-01-01");
  assert.equal(addDaysToDayKey("2026-02-28", 1), "2026-03-01");
});

test("computeDesiredSession: ventanas del dia", () => {
  const at = (minutesOfDay, dayKey = "2026-11-13") => {
    const utcMs =
      Date.parse(dayKey + "T00:00:00Z") +
      minutesOfDay * 60000 +
      3 * 60 * 60 * 1000; /* BA = UTC-3 fijo */

    return getCivilNow(TZ, new Date(utcMs));
  };

  /* 23:30 -> manana. */
  assert.deepEqual(computeDesiredSession({ civil: at(23 * 60 + 30), startMinutes: 1410 }), {
    targetDay: "2026-11-14",
    phase: "evening",
  });

  /* 23:29 -> nada. */
  assert.equal(computeDesiredSession({ civil: at(23 * 60 + 29), startMinutes: 1410 }), null);

  /* 00:05 -> HOY (continuacion nocturna). */
  assert.deepEqual(computeDesiredSession({ civil: at(5, "2026-11-14"), startMinutes: 1410 }), {
    targetDay: "2026-11-14",
    phase: "evening",
  });

  /* 02:00 -> catch-up de HOY. */
  assert.deepEqual(computeDesiredSession({ civil: at(2 * 60, "2026-11-14"), startMinutes: 1410 }), {
    targetDay: "2026-11-14",
    phase: "catchup",
  });

  /* 06:00 y 12:00 -> nada. */
  assert.equal(computeDesiredSession({ civil: at(6 * 60, "2026-11-14"), startMinutes: 1410 }), null);
  assert.equal(computeDesiredSession({ civil: at(12 * 60, "2026-11-14"), startMinutes: 1410 }), null);
});

/* =========================================================
   CONTRATO HTTP
========================================================= */

test("buildBatchUrl: global sin scopeId/entityId; club con ambos", () => {
  const globalUrl = buildBatchUrl({
    baseUrl: "http://127.0.0.1:5000",
    context: "global",
    day: TARGET_DAY,
    games: [{ gameType: "bingo", source: "generated" }],
  });

  const globalParsed = new URL(globalUrl);

  assert.equal(globalParsed.origin + globalParsed.pathname, "http://127.0.0.1:5000/api/game-contents/batch");
  assert.equal(globalParsed.searchParams.get("context"), "global");
  assert.equal(globalParsed.searchParams.get("day"), TARGET_DAY);
  assert.equal(globalParsed.searchParams.get("scopeId"), null);
  assert.equal(globalParsed.searchParams.get("entityId"), null);

  const clubUrl = buildBatchUrl({
    baseUrl: "http://127.0.0.1:5000",
    context: "club",
    day: TARGET_DAY,
    games: [{ gameType: "bingo", source: "generated" }],
    scopeId: "69680dce247a6c820343bd24",
    entityId: "68429af7587b60bfbe49342b",
  });

  const clubParsed = new URL(clubUrl);

  assert.equal(clubParsed.searchParams.get("scopeId"), "69680dce247a6c820343bd24");
  assert.equal(clubParsed.searchParams.get("entityId"), "68429af7587b60bfbe49342b");
});

test("isBatchResponseComplete: solo 200 + version + todos los juegos", () => {
  const expectedGames = [{ gameType: "bingo" }];

  assert.equal(
    isBatchResponseComplete({
      status: 200,
      json: { version: TARGET_DAY, data: { bingo: {} } },
      targetDay: TARGET_DAY,
      expectedGames,
    }),
    true,
  );

  assert.equal(
    isBatchResponseComplete({
      status: 503,
      json: { version: TARGET_DAY, data: { bingo: {} } },
      targetDay: TARGET_DAY,
      expectedGames,
    }),
    false,
  );

  assert.equal(
    isBatchResponseComplete({
      status: 200,
      json: { version: "2026-11-13", data: { bingo: {} } },
      targetDay: TARGET_DAY,
      expectedGames,
    }),
    false,
  );

  assert.equal(
    isBatchResponseComplete({
      status: 200,
      json: { version: TARGET_DAY, data: {} },
      targetDay: TARGET_DAY,
      expectedGames,
    }),
    false,
  );
});

/* =========================================================
   SCHEDULER
========================================================= */

test("desactivado por defecto: PREWARM_ENABLED ausente no hace nada", async () => {
  const mock = createFetchMock();
  let currentMs = AT_2330;

  const scheduler = createPrewarmScheduler({
    env: { FRONTEND_BASE_URL: "https://frontend.example" },
    port: 5000,
    fetchImpl: mock.impl,
    now: () => new Date(currentMs),
    isDbReady: () => true,
    log: () => {},
  });

  await scheduler.tick();

  assert.equal(mock.calls.length, 0);
  assert.equal(scheduler.getState().session, null);
  assert.equal(scheduler.getState().enabled, false);
});

test("startPrewarmScheduler: con PREWARM_ENABLED ausente devuelve null", () => {
  const previous = process.env.PREWARM_ENABLED;

  delete process.env.PREWARM_ENABLED;

  try {
    assert.equal(startPrewarmScheduler({ port: 5000 }), null);
  } finally {
    if (previous !== undefined) {
      process.env.PREWARM_ENABLED = previous;
    }
  }
});

test("23:30 BA prepara el dia siguiente con el batch correcto", async () => {
  const mock = createFetchMock();
  const { scheduler } = createScheduler({ startMs: AT_2330, fetch: mock });

  await scheduler.tick();

  assert.equal(mock.calls.length, 2, "manifiesto + batch");

  const manifestUrl = new URL(mock.calls[0].url);

  assert.equal(manifestUrl.host, "frontend.example");
  assert.equal(manifestUrl.pathname, "/api/daily-content-manifest");
  assert.equal(manifestUrl.searchParams.get("day"), TARGET_DAY);

  const batchUrl = new URL(mock.calls[1].url);

  assert.equal(
    batchUrl.origin + batchUrl.pathname,
    "http://127.0.0.1:5000/api/game-contents/batch",
  );
  assert.equal(batchUrl.searchParams.get("context"), "global");
  assert.equal(batchUrl.searchParams.get("day"), TARGET_DAY);
  assert.equal(batchUrl.searchParams.get("scopeId"), null);
  assert.equal(batchUrl.searchParams.get("entityId"), null);

  const games = JSON.parse(batchUrl.searchParams.get("games"));

  assert.deepEqual(
    games.map((game) => game.gameType).sort(),
    [...GLOBAL_GAMES].sort(),
  );
  assert.ok(games.every((game) => game.source === "generated"));

  const state = scheduler.getState();

  assert.equal(state.session.success, true);
  assert.equal(state.session.targetDay, TARGET_DAY);
  assert.equal(state.session.attempts, 1);
});

test("despues del exito no hay mas peticiones para el mismo targetDay", async () => {
  const mock = createFetchMock();
  const { scheduler, setTime } = createScheduler({ startMs: AT_2330, fetch: mock });

  await scheduler.tick();

  assert.equal(mock.calls.length, 2);

  setTime(AT_2335);
  await scheduler.tick();

  setTime(AT_2305_NEXT); // 00:05 BA del dia siguiente
  await scheduler.tick();

  setTime(AT_1200_NEXT);
  await scheduler.tick();

  assert.equal(mock.calls.length, 2, "ninguna peticion adicional");
  assert.equal(scheduler.getState().session.success, true);
});

test("00:05 BA usa el dia de HOY: el mismo target que fijaria 23:30 del dia anterior", async () => {
  const mock = createFetchMock();
  const { scheduler } = createScheduler({
    startMs: AT_2305_NEXT,
    fetch: mock,
  });

  await scheduler.tick();

  const batchUrl = new URL(mock.calls[1].url);

  assert.equal(batchUrl.searchParams.get("day"), TARGET_DAY);

  const state = scheduler.getState();

  assert.equal(state.session.targetDay, TARGET_DAY);
  assert.equal(state.session.phase, "evening");
});

test("reintentos tras medianoche mantienen el MISMO targetDay", async () => {
  const mock = createFetchMock({ batch: { status: 503 } });
  const { scheduler, setTime } = createScheduler({
    startMs: AT_2330,
    fetch: mock,
  });

  await scheduler.tick();

  assert.equal(scheduler.getState().session.success, false);
  assert.equal(scheduler.getState().session.attempts, 1);

  setTime(AT_2305_NEXT); // 00:05 BA: no se recalcula manana

  await scheduler.tick();

  const state = scheduler.getState();

  assert.equal(state.session.targetDay, TARGET_DAY);
  assert.equal(state.session.attempts, 2);
  assert.equal(state.session.phase, "evening");

  const batchUrl = new URL(mock.calls[3].url);

  assert.equal(batchUrl.searchParams.get("day"), TARGET_DAY);
});

test("al agotarse la ventana nocturna (00:10) pasa a catch-up sin cambiar targetDay", async () => {
  const mock = createFetchMock({ batch: { status: 503 } });
  const { scheduler, setTime } = createScheduler({
    startMs: AT_2330,
    fetch: mock,
  });

  await scheduler.tick();

  setTime(AT_0010_NEXT);

  await scheduler.tick();

  const state = scheduler.getState();

  assert.equal(state.session.phase, "catchup", "la sesion pasa a catch-up");
  assert.equal(state.session.targetDay, TARGET_DAY, "mismo targetDay");
  assert.equal(state.closedTargetDays.length, 0);
});

test("reinicio del proceso a las 02:00: catch-up con tope de intentos", async () => {
  const mock = createFetchMock({ batch: { status: 503 } });
  const { scheduler, setTime } = createScheduler({
    startMs: AT_0200_NEXT,
    fetch: mock,
  });

  await scheduler.tick();

  let state = scheduler.getState();

  assert.equal(state.session.phase, "catchup");
  assert.equal(state.session.targetDay, TARGET_DAY);
  assert.equal(state.session.attempts, 1);

  /* Diez intentos fallidos cierran la sesion (tope). */
  for (let attempt = 0; attempt < PREWARM_CATCHUP_MAX_ATTEMPTS; attempt += 1) {
    await scheduler.tick();
  }

  state = scheduler.getState();

  assert.equal(state.session, null);
  assert.ok(
    state.closedTargetDays.includes(TARGET_DAY),
    "el targetDay cerrado no se reintenta",
  );

  const callsAfterClose = mock.calls.length;

  setTime(AT_1200_NEXT);
  await scheduler.tick();
  setTime(AT_2330_NEXT_NIGHT); // nueva noche: target distinto -> nueva sesion
  await scheduler.tick();

  assert.ok(mock.calls.length > callsAfterClose);

  const lastBatchUrl = new URL(
    [...mock.calls].reverse().find((call) => call.url.includes("/batch")).url,
  );

  assert.equal(lastBatchUrl.searchParams.get("day"), "2026-11-15");
});

test("reintenta por 503, 500, red, timeout e incompleto hasta el exito", async () => {
  const failures = [
    { batch: { status: 503 } },
    { batch: { status: 500 } },
    { batch: "throw" },
    { batch: "hang" },
    { batch: { status: 200, json: { version: TARGET_DAY, data: {} } } },
  ];

  for (const failure of failures) {
    const mock = createFetchMock(failure);
    const { scheduler } = createScheduler({ startMs: AT_2330, fetch: mock });

    await scheduler.tick();

    const state = scheduler.getState();

    assert.equal(state.session.success, false, JSON.stringify(failure));
    assert.equal(state.session.attempts, 1, JSON.stringify(failure));

    /* El reintento del siguiente tick llega al exito. */
    const okMock = createFetchMock();
    const recovering = createScheduler({ startMs: AT_2330, fetch: okMock });

    await recovering.scheduler.tick();
    await recovering.scheduler.tick();

    assert.equal(recovering.scheduler.getState().session.success, true);
  }
});

test("sin ejecuciones solapadas dentro del proceso", async () => {
  const mock = createFetchMock({ manifest: "hang" });
  const { scheduler } = createScheduler({
    startMs: AT_2330,
    fetch: mock,
    manifestTimeoutMs: 10000,
  });

  const first = scheduler.tick();

  /* El segundo tick entra mientras el primero sigue en
     vuelo: se salta sin sumar llamadas. */
  await scheduler.tick();

  assert.equal(mock.calls.length, 1, "una sola corrida en vuelo");
  assert.equal(scheduler.getState().inFlight, true);

  mock.releaseManifest();
  await first;

  assert.equal(scheduler.getState().inFlight, false);
  assert.equal(scheduler.getState().session.success, true);
});

test("fuera de las ventanas no hay sesion ni peticiones", async () => {
  const mock = createFetchMock();
  const { scheduler, setTime } = createScheduler({
    startMs: AT_1200_NEXT,
    fetch: mock,
  });

  await scheduler.tick();

  assert.equal(mock.calls.length, 0);
  assert.equal(scheduler.getState().session, null);

  setTime(AT_2330 - 60 * 1000); // 23:29 BA
  await scheduler.tick();

  assert.equal(mock.calls.length, 0);
});

test("FRONTEND_BASE_URL ausente: scheduler inactivo con error de configuracion", async () => {
  const mock = createFetchMock();
  const logs = createLogCapture();
  let currentMs = AT_2330;

  const scheduler = createPrewarmScheduler({
    env: { PREWARM_ENABLED: "true" },
    port: 5000,
    fetchImpl: mock.impl,
    now: () => new Date(currentMs),
    isDbReady: () => true,
    log: logs.log,
  });

  await scheduler.tick();
  await scheduler.tick();

  assert.equal(mock.calls.length, 0);
  assert.ok(
    scheduler
      .getState()
      .configErrors.some((error) => error.includes("FRONTEND_BASE_URL")),
  );
  assert.equal(
    logs.entries.filter((entry) =>
      entry.message.includes("Configuracion invalida"),
    ).length,
    1,
    "log unico de configuracion invalida",
  );
});

/* =========================================================
   VALIDACION DE CONFIGURACION
   (PREWARM_HOUR / PREWARM_TIMEZONE / FRONTEND_BASE_URL)
========================================================= */

/* Helper de logs capturados (declaracion hoisted: usable en
   cualquier test del modulo). */
function createLogCapture() {
  const entries = [];

  return {
    entries,
    log: (message, meta) => {
      entries.push({ message, meta });
    },
  };
}

function createConfiguredScheduler({ env, startMs = AT_2330, mock, logs }) {
  let currentMs = startMs;

  const scheduler = createPrewarmScheduler({
    env: createEnv(env),
    port: 5000,
    fetchImpl: mock.impl,
    now: () => new Date(currentMs),
    isDbReady: () => true,
    log: logs.log,
  });

  return {
    scheduler,
    setTime: (ms) => {
      currentMs = ms;
    },
  };
}

test("PREWARM_HOUR invalida (sintaxis o rango): scheduler inactivo y error claro", async () => {
  for (const badHour of ["25:00", "abc", "2330", "18:00", "00:30", "19:59", "23:60"]) {
    const mock = createFetchMock();
    const logs = createLogCapture();
    const { scheduler } = createConfiguredScheduler({
      env: { PREWARM_HOUR: badHour },
      mock,
      logs,
    });

    await scheduler.tick();
    await scheduler.tick();

    assert.equal(mock.calls.length, 0, badHour);
    assert.equal(scheduler.getState().session, null, badHour);
    assert.ok(
      scheduler
        .getState()
        .configErrors.some((error) => error.includes("PREWARM_HOUR")),
      badHour,
    );

    const warnings = logs.entries.filter((entry) =>
      entry.message.includes("Configuracion invalida"),
    );

    assert.equal(warnings.length, 1, badHour);
    assert.deepEqual(
      warnings[0].meta.errors,
      scheduler.getState().configErrors,
      badHour,
    );
  }
});

test("PREWARM_HOUR valida custom (22:00): arranca recien a las 22:00 BA con el target del dia siguiente", async () => {
  const mock = createFetchMock();
  const logs = createLogCapture();

  /* 21:59 BA del 13 = 2026-11-14T00:59:00Z. */
  const { scheduler, setTime } = createConfiguredScheduler({
    env: { PREWARM_HOUR: "22:00" },
    mock,
    logs,
    startMs: Date.parse("2026-11-14T00:59:00Z"),
  });

  await scheduler.tick();

  assert.equal(mock.calls.length, 0, "a las 21:59 todavia no arranca");
  assert.equal(scheduler.getState().session, null);
  assert.deepEqual(scheduler.getState().configErrors, []);

  /* 22:00 BA del 13 = 2026-11-14T01:00:00Z -> target 2026-11-14. */
  setTime(Date.parse("2026-11-14T01:00:00Z"));
  await scheduler.tick();

  assert.equal(mock.calls.length, 2, "manifiesto + batch");

  const batchUrl = new URL(mock.calls[1].url);

  assert.equal(batchUrl.searchParams.get("day"), TARGET_DAY);
  assert.equal(scheduler.getState().session.targetDay, TARGET_DAY);
  assert.equal(scheduler.getState().session.success, true);
});

test("PREWARM_TIMEZONE invalida: scheduler inactivo sin lanzar excepciones", async () => {
  const mock = createFetchMock();
  const logs = createLogCapture();
  const { scheduler } = createConfiguredScheduler({
    env: { PREWARM_TIMEZONE: "Not/AZone" },
    mock,
    logs,
  });

  await scheduler.tick();
  await scheduler.tick();

  assert.equal(mock.calls.length, 0);
  assert.equal(scheduler.getState().session, null);
  assert.ok(
    scheduler
      .getState()
      .configErrors.some((error) => error.includes("PREWARM_TIMEZONE")),
  );
  assert.equal(
    logs.entries.filter((entry) =>
      entry.message.includes("Configuracion invalida"),
    ).length,
    1,
  );
});

test("startPrewarmScheduler: configuracion invalida no arranca el scheduler", () => {
  const previousEnabled = process.env.PREWARM_ENABLED;
  const previousHour = process.env.PREWARM_HOUR;
  const originalError = console.error;
  const errors = [];

  process.env.PREWARM_ENABLED = "true";
  process.env.PREWARM_HOUR = "12:00";
  console.error = (message, meta) => {
    errors.push({ message, meta });
  };

  try {
    assert.equal(startPrewarmScheduler({ port: 5000 }), null);
  } finally {
    console.error = originalError;

    if (previousEnabled === undefined) {
      delete process.env.PREWARM_ENABLED;
    } else {
      process.env.PREWARM_ENABLED = previousEnabled;
    }

    if (previousHour === undefined) {
      delete process.env.PREWARM_HOUR;
    } else {
      process.env.PREWARM_HOUR = previousHour;
    }
  }

  assert.equal(errors.length, 1);
  assert.ok(errors[0].message.includes("Configuracion invalida"));
  assert.ok(
    errors[0].meta.errors.some((error) => error.includes("PREWARM_HOUR")),
  );
});

/* =========================================================
   TOKEN INTERNO DEL BATCH (X-Futear-Internal)
========================================================= */

const INTERNAL_TOKEN_TEST = "token-solo-para-tests-0123456789abcdef";

test("el batch del pre-warm envia X-Futear-Internal cuando el token esta configurado", async () => {
  const mock = createFetchMock();

  const { scheduler } = createScheduler({
    startMs: AT_2330,
    fetch: mock,
    env: { CONTENT_INTERNAL_TOKEN: INTERNAL_TOKEN_TEST },
  });

  await scheduler.tick();

  assert.equal(mock.calls.length, 2);

  /* Manifiesto (frontend): NO lleva el token interno. */
  assert.equal(
    mock.calls[0].opts.headers?.["X-Futear-Internal"],
    undefined,
  );

  /* Batch (loopback al backend): SI lleva el token. */
  const batchCall = mock.calls[1];

  assert.equal(
    batchCall.opts.headers["X-Futear-Internal"],
    INTERNAL_TOKEN_TEST,
  );
  assert.equal(batchCall.opts.headers.Accept, "application/json");
});

test("sin CONTENT_INTERNAL_TOKEN no se envia X-Futear-Internal", async () => {
  const mock = createFetchMock();
  const { scheduler } = createScheduler({ startMs: AT_2330, fetch: mock });

  await scheduler.tick();

  assert.equal(mock.calls.length, 2);

  const batchCall = mock.calls[1];

  assert.equal(
    Object.prototype.hasOwnProperty.call(
      batchCall.opts.headers,
      "X-Futear-Internal",
    ),
    false,
  );
});

test("token vacio o solo espacios no se envia (sin header vacio)", async () => {
  for (const token of ["", "   "]) {
    const mock = createFetchMock();

    const { scheduler } = createScheduler({
      startMs: AT_2330,
      fetch: mock,
      env: { CONTENT_INTERNAL_TOKEN: token },
    });

    await scheduler.tick();

    assert.equal(mock.calls.length, 2);
    assert.equal(
      Object.prototype.hasOwnProperty.call(
        mock.calls[1].opts.headers,
        "X-Futear-Internal",
      ),
      false,
      JSON.stringify(token),
    );
  }
});
