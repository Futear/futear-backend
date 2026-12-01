/* =========================================================
   SCHEDULER DE PRE-GENERACION DIARIA (PRE-WARM)
   =========================================================

   Prepara el contenido GENERATED del dia siguiente ANTES de
   que llegue el primer usuario, reutilizando el endpoint
   batch EXISTENTE por HTTP local (loopback). No duplica el
   orquestador: la generacion, el claim/lease, la
   persistencia en GameContentDay y la identidad diaria son
   EXACTAMENTE las del controller.

   Diseno (auditado 2026-11):

     - DESACTIVADO por defecto: solo corre con
       PREWARM_ENABLED === "true".
     - Configuracion invalida (PREWARM_HOUR fuera de
       [20:00, 23:59], PREWARM_TIMEZONE desconocida o
       FRONTEND_BASE_URL ausente): log de error claro y
       scheduler INACTIVO (sin ticks ni peticiones).
     - Arranca SOLO cuando el servidor HTTP ya esta
       escuchando (index.js lo invoca dentro del callback de
       app.listen) para que el loopback este disponible.
     - Obtiene la lista de juegos del MANIFIESTO del frontend
       (GET {FRONTEND_BASE_URL}/api/daily-content-manifest),
       que se construye con la misma configuracion y
       funciones del producto. Sin listas duplicadas aca.
     - Llama por HTTP local al GET /api/game-contents/batch
       con context, dayKey objetivo y los juegos generated
       del manifiesto (mismo contrato que el frontend).
     - Exito SOLO con HTTP 200 + version === targetDay +
       todos los generated presentes (el gate del batch ya
       garantiza 200 <=> batch completo; la verificacion es
       defensa paritaria a fetchDailyContents del frontend).

   Horario y ventanas (America/Argentina/Buenos_Aires por
   default, configurable):

     - 23:30 (PREWARM_HOUR): primera corrida preparando el
       dia siguiente (dayKey de manana en la TZ configurada).
     - Reintentos cada PREWARM_TICK_MS (60 s) ante 503, 500,
       error de red, timeout o respuesta incompleta.
     - El targetDay se calcula UNA VEZ al entrar a la ventana
       y NO cambia despues de la medianoche: a las 00:05 el
       objetivo sigue siendo el mismo dia que a las 23:30.
     - Ventana nocturna acotada POR TIEMPO: termina a las
       00:10 (EVENING_WINDOW_END_MINUTES) -> con 60 s de
       cadencia son ~40 intentos maximo.
     - Si al llegar a 00:10 no hubo exito, la sesion pasa a
       catch-up: misma corrida acotada hasta las 06:00 y con
       un tope adicional de CATCHUP_MAX_ATTEMPTS intentos.
       Agotado el catch-up, la sesion se cierra (el primer
       usuario del dia dispara la generacion por el camino
       normal, como siempre). El catch-up tambien corre al
       REINICIAR el proceso dentro de [00:00, 06:00).
     - DESPUES del exito no hay mas peticiones para ese
       targetDay (guard en memoria por dia cerrado).

   Concurrencia:
     - Dentro del proceso: flag inFlight (un solo intento
       simultaneo; los ticks durante una corrida se saltan).
     - Entre instancias: la idempotencia de GameContentDay
       (claim/lease atomico del batch) garantiza UNA sola
       generacion por identidad; las demas instancias
       observan ready/busy y reintentan sin duplicar trabajo.

   LIMITACION documentada: la cobertura del horario elegido
   es Argentina y America (zonas >= +3 h de BA ya empezaron
   el dia siguiente a las 23:30 BA; su primer usuario
   dispara la generacion normal).
========================================================= */

import mongoose from "mongoose";

export const PREWARM_TICK_MS = 60 * 1000;

export const PREWARM_MANIFEST_TIMEOUT_MS = 10 * 1000;
export const PREWARM_BATCH_TIMEOUT_MS = 60 * 1000;

/* Ventanas civiles en minutos del dia (TZ configurada). */
export const PREWARM_EVENING_END_MINUTES = 10; // 00:10
export const PREWARM_CATCHUP_END_MINUTES = 6 * 60; // 06:00
export const PREWARM_CATCHUP_MAX_ATTEMPTS = 10;

const DEFAULT_TIMEZONE = "America/Argentina/Buenos_Aires";
const DEFAULT_START_MINUTES = 23 * 60 + 30; // 23:30

/* Rango permitido de PREWARM_HOUR: horarios compatibles con
   la ventana nocturna (fin 00:10) y el catch-up (hasta 06:00).
   Fuera de [20:00, 23:59] el target/ventana pierden sentido
   (ventanas gigantes o target desplazado un dia). */
export const PREWARM_HOUR_MIN_MINUTES = 20 * 60; // 20:00
export const PREWARM_HOUR_MAX_MINUTES = 23 * 60 + 59; // 23:59

/* =========================================================
   TIEMPO CIVIL (sin dependencias nuevas)
   =========================================================

   El dayKey es el dia CIVIL del usuario (frontend). El
   scheduler opera sobre la civil de la TZ configurada via
   Intl: artimetica de calendario pura, DST-safe.
========================================================= */

export function getCivilNow(timeZone, date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);

  const get = (type) =>
    Number(parts.find((part) => part.type === type)?.value);

  const year = get("year");
  const month = get("month");
  const day = get("day");
  let hour = get("hour");
  const minute = get("minute");

  /* Algunos entornos devuelven "24" a medianoche. */
  if (hour === 24) {
    hour = 0;
  }

  return {
    year,
    month,
    day,
    hour,
    minute,
    minutesOfDay: hour * 60 + minute,
    dayKey: `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
  };
}

function pad2(value) {
  return String(value).padStart(2, "0");
}

export function addDaysToDayKey(dayKey, amount) {
  const [year, month, day] = dayKey.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + amount));

  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
}

function dayKeyToUtcMs(dayKey, minutesOfDay = 0) {
  const [year, month, day] = dayKey.split("-").map(Number);

  return Date.UTC(year, month - 1, day, 0, minutesOfDay);
}

/* Offset real de la TZ en ESTE instante (ms que hay que
   restar a un instante UTC para obtener la civil). Asume el
   offset constante dentro de la ventana de una sesion:
   valido para ART (sin DST) y para ventanas de horas. */
function timezoneOffsetMs(civil, nowMs) {
  return dayKeyToUtcMs(civil.dayKey, civil.minutesOfDay) - nowMs;
}

function civilDeadlineMs(targetDay, endMinutes, offsetMs) {
  return dayKeyToUtcMs(targetDay, endMinutes) - offsetMs;
}

function parseHourMinutes(value) {
  if (typeof value !== "string" || !value.includes(":")) {
    return null;
  }

  const [hour, minute] = value.split(":").map((part) =>
    Number.parseInt(part, 10),
  );

  if (
    !Number.isInteger(hour) ||
    !Number.isInteger(minute) ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59
  ) {
    return null;
  }

  return hour * 60 + minute;
}

/* =========================================================
   SESION / TARGET
   =========================================================

   Decide el targetDay segun la civil de la TZ:

     - minutos >= 23:30  -> target = MANANA (sesion nocturna).
     - minutos <  00:10  -> target = HOY (continuacion de la
       noche anterior: el MISMO targetDay que a las 23:30).
     - minutos <  06:00  -> target = HOY (catch-up de
       recuperacion, tope de intentos).
     - resto del dia     -> nada.
========================================================= */

export function computeDesiredSession({ civil, startMinutes }) {
  if (civil.minutesOfDay >= startMinutes) {
    return {
      targetDay: addDaysToDayKey(civil.dayKey, 1),
      phase: "evening",
    };
  }

  if (civil.minutesOfDay < PREWARM_EVENING_END_MINUTES) {
    return {
      targetDay: civil.dayKey,
      phase: "evening",
    };
  }

  if (civil.minutesOfDay < PREWARM_CATCHUP_END_MINUTES) {
    return {
      targetDay: civil.dayKey,
      phase: "catchup",
    };
  }

  return null;
}

/* =========================================================
   CONTRATO HTTP (puro, testeable)
   ========================================================= */

export function buildBatchUrl({
  baseUrl,
  context,
  day,
  games,
  scopeId = null,
  entityId = null,
}) {
  const params = new URLSearchParams({
    context,
    day,
    games: JSON.stringify(games),
  });

  /* Identico al hook: solo context != global envia
     scopeId/entityId. */
  if (context !== "global" && scopeId) {
    params.append("scopeId", String(scopeId));
  }

  if (context !== "global" && entityId) {
    params.append("entityId", String(entityId));
  }

  return `${baseUrl}/api/game-contents/batch?${params}`;
}

export function isBatchResponseComplete({
  status,
  json,
  targetDay,
  expectedGames,
}) {
  if (status !== 200) {
    return false;
  }

  if (!json || json.version !== targetDay) {
    return false;
  }

  const data = json?.data;

  if (!data || typeof data !== "object") {
    return false;
  }

  return expectedGames.every((game) => Boolean(data[game.gameType]));
}

async function fetchWithTimeout(url, timeoutMs, fetchImpl, headers = null) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const options = headers
    ? { signal: controller.signal, headers }
    : { signal: controller.signal };

  try {
    return await fetchImpl(url, options);
  } finally {
    clearTimeout(timer);
  }
}

/* =========================================================
   SCHEDULER
   ========================================================= */

export function createPrewarmScheduler({
  env = {},
  port = null,
  fetchImpl = fetch,
  now = () => new Date(),
  isDbReady = null,
  log = console.log,
  manifestTimeoutMs = PREWARM_MANIFEST_TIMEOUT_MS,
  batchTimeoutMs = PREWARM_BATCH_TIMEOUT_MS,
} = {}) {
  const enabled = env.PREWARM_ENABLED === "true";

  /* Token interno del batch (mismo secreto que exige el
     backend en X-Futear-Internal). El pre-warm llama por
     loopback al MISMO endpoint, asi que debe autenticarse
     igual que los Workers. Sin token configurado no se
     envia header: el backend responde 401/503 y el
     scheduler lo reporta como batch incompleto (visible,
     no silencioso). Nunca se registra el valor. */
  const internalToken =
    typeof env.CONTENT_INTERNAL_TOKEN === "string"
      ? env.CONTENT_INTERNAL_TOKEN
      : "";

  /* Errores de configuracion: con alguno presente el
     scheduler queda INACTIVO (startPrewarmScheduler no lo
     arranca y tick no corre). Se acumulan para reportar
     un diagnostico unico y claro en el arranque. */
  const configErrors = [];

  /* PREWARM_TIMEZONE: validada con Intl ANTES de usarse;
     una zona invalida no debe producir excepciones en cada
     tick. Sin definir -> America/Argentina/Buenos_Aires. */
  let timeZone = DEFAULT_TIMEZONE;

  if (env.PREWARM_TIMEZONE) {
    try {
      new Intl.DateTimeFormat("en-CA", {
        timeZone: env.PREWARM_TIMEZONE,
      });

      timeZone = env.PREWARM_TIMEZONE;
    } catch {
      configErrors.push(
        'PREWARM_TIMEZONE invalida: "' + env.PREWARM_TIMEZONE + '"',
      );
    }
  }

  /* PREWARM_HOUR: "HH:MM" dentro de [20:00, 23:59], unico
     rango compatible con la ventana nocturna (fin 00:10) y
     el catch-up (hasta 06:00). Sin definir -> 23:30. */
  let startMinutes = DEFAULT_START_MINUTES;

  if (env.PREWARM_HOUR) {
    const parsed = parseHourMinutes(env.PREWARM_HOUR);

    if (
      parsed === null ||
      parsed < PREWARM_HOUR_MIN_MINUTES ||
      parsed > PREWARM_HOUR_MAX_MINUTES
    ) {
      configErrors.push(
        'PREWARM_HOUR invalida: "' + env.PREWARM_HOUR + '"' +
        " (usar HH:MM entre 20:00 y 23:59)",
      );
    } else {
      startMinutes = parsed;
    }
  }

  const scopeSlugs = (env.PREWARM_SCOPES || "global")
    .split(",")
    .map((slug) => slug.trim())
    .filter(Boolean);
  const frontendBaseUrl = (env.FRONTEND_BASE_URL || "").replace(/\/+$/, "");

  if (!frontendBaseUrl) {
    configErrors.push("FRONTEND_BASE_URL no configurado");
  }

  const backendPort =
    port ?? (Number.parseInt(env.PORT ?? "", 10) || 5000);

  const state = {
    enabled,
    /* { targetDay, phase: "evening"|"catchup", attempts,
          catchupAttempts, deadlineMs, success } */
    session: null,
    inFlight: false,
    closedTargetDays: new Set(),
    configWarned: false,
  };

  function checkDbReady() {
    if (isDbReady) {
      return Boolean(isDbReady());
    }

    try {
      return mongoose.connection.readyState === 1;
    } catch {
      return false;
    }
  }

  function closeSession(session, reason) {
    state.closedTargetDays.add(session.targetDay);
    state.session = null;

    log("[Prewarm] Sesion cerrada sin exito", {
      targetDay: session.targetDay,
      phase: session.phase,
      reason,
      attempts: session.attempts,
    });
  }

  async function fetchManifest(targetDay) {
    const url = `${frontendBaseUrl}/api/daily-content-manifest?day=${targetDay}`;

    const response = await fetchWithTimeout(url, manifestTimeoutMs, fetchImpl);

    if (!response.ok) {
      return { ok: false, reason: `manifest HTTP ${response.status}` };
    }

    let json = null;

    try {
      json = await response.json();
    } catch {
      return { ok: false, reason: "manifest JSON invalido" };
    }

    if (!json || !Array.isArray(json.scopes)) {
      return { ok: false, reason: "manifest sin scopes" };
    }

    return { ok: true, scopes: json.scopes };
  }

  async function runScopeBatch(scope, targetDay) {
    /* Defensivo: el manifiesto ya filtra generated. */
    const games = (scope.games || []).filter(
      (game) => game && game.gameType && game.source === "generated",
    );

    if (!games.length) {
      return { complete: true, skipped: true };
    }

    const url = buildBatchUrl({
      baseUrl: `http://127.0.0.1:${backendPort}`,
      context: scope.context,
      day: targetDay,
      games,
      scopeId: scope.scopeId,
      entityId: scope.entityId,
    });

    let response;

    try {
      response = await fetchWithTimeout(
        url,
        batchTimeoutMs,
        fetchImpl,
        internalToken.trim() !== ""
          ? { Accept: "application/json", "X-Futear-Internal": internalToken }
          : { Accept: "application/json" },
      );
    } catch (err) {
      const reason = err?.name === "AbortError" ? "timeout" : "network error";

      log("[Prewarm] Batch inaccesible", {
        scope: scope.slug,
        context: scope.context,
        targetDay,
        reason,
        message: err?.message,
      });

      return { complete: false, reason };
    }

    let json = null;

    try {
      json = await response.json();
    } catch {
      /* json queda null: respuesta incompleta. */
    }

    const complete = isBatchResponseComplete({
      status: response.status,
      json,
      targetDay,
      expectedGames: games,
    });

    if (!complete) {
      log("[Prewarm] Batch incompleto o en error", {
        scope: scope.slug,
        context: scope.context,
        targetDay,
        status: response.status,
        expectedGames: games.map((game) => game.gameType),
      });
    }

    return { complete, status: response.status };
  }

  async function runAttempt(session) {
    const attemptStartedAtMs = now().getTime();

    session.attempts += 1;

    try {
      const manifest = await fetchManifest(session.targetDay);

      if (!manifest.ok) {
        log("[Prewarm] Manifiesto no disponible", {
          targetDay: session.targetDay,
          attempt: session.attempts,
          reason: manifest.reason,
        });

        return;
      }

      /* Etapa 1: solo los scopes configurados (default
         "global"). Un scope no-global sin scopeId no tiene
         identidad correcta -> se omite con log. */
      const selectedScopes = manifest.scopes.filter((scope) => {
        if (!scopeSlugs.includes(scope.slug)) {
          return false;
        }

        if (scope.context !== "global" && !scope.scopeId) {
          log("[Prewarm] Scope sin scopeId omitido", {
            scope: scope.slug,
            context: scope.context,
          });

          return false;
        }

        return true;
      });

      if (!selectedScopes.length) {
        log("[Prewarm] El manifiesto no trae scopes solicitados", {
          targetDay: session.targetDay,
          requested: scopeSlugs,
          available: manifest.scopes.map((scope) => scope.slug),
        });

        return;
      }

      let allComplete = true;

      for (const scope of selectedScopes) {
        const result = await runScopeBatch(scope, session.targetDay);

        if (!result.complete) {
          allComplete = false;
        }
      }

      if (allComplete) {
        session.success = true;

        log("[Prewarm] Contenido del dia preparado", {
          targetDay: session.targetDay,
          attempts: session.attempts,
          durationMs: now().getTime() - attemptStartedAtMs,
          scopes: selectedScopes.map((scope) => scope.slug),
        });
      }
    } catch (err) {
      log("[Prewarm] Error inesperado en intento", {
        targetDay: session.targetDay,
        attempt: session.attempts,
        message: err?.message,
      });
    }
  }

  async function tick() {
    if (!enabled) {
      return;
    }

    if (configErrors.length) {
      /* Mal configurado: log unico, sin reintentos ni
         peticiones inutiles. */
      if (!state.configWarned) {
        state.configWarned = true;

        log("[Prewarm] Configuracion invalida: scheduler inactivo", {
          errors: configErrors,
        });
      }

      return;
    }

    if (state.inFlight) {
      return;
    }

    const nowDate = now();
    const civil = getCivilNow(timeZone, nowDate);
    const desired = computeDesiredSession({ civil, startMinutes });

    if (!desired) {
      return;
    }

    if (state.closedTargetDays.has(desired.targetDay)) {
      return;
    }

    let session = state.session;

    if (!session || session.targetDay !== desired.targetDay) {
      const offsetMs = timezoneOffsetMs(civil, nowDate.getTime());
      const endMinutes =
        desired.phase === "evening"
          ? PREWARM_EVENING_END_MINUTES
          : PREWARM_CATCHUP_END_MINUTES;

      session = {
        targetDay: desired.targetDay,
        phase: desired.phase,
        attempts: 0,
        catchupAttempts: 0,
        deadlineMs: civilDeadlineMs(
          desired.targetDay,
          endMinutes,
          offsetMs,
        ),
        success: false,
      };

      state.session = session;

      log("[Prewarm] Sesion iniciada", {
        targetDay: session.targetDay,
        phase: session.phase,
        timezone: timeZone,
      });
    }

    if (session.success) {
      /* Nada que hacer: sin peticiones permanentes. */
      return;
    }

    if (
      session.phase === "catchup" &&
      session.catchupAttempts >= PREWARM_CATCHUP_MAX_ATTEMPTS
    ) {
      closeSession(session, "catchup-max-attempts");
      return;
    }

    if (nowDate.getTime() >= session.deadlineMs) {
      if (session.phase === "evening") {
        /* Transicion nocturna -> catch-up: misma corrida,
           misma fecha objetivo, ventana acotada hasta 06:00
           con tope adicional de intentos. */
        session.phase = "catchup";
        session.catchupAttempts = 0;

        const offsetMs = timezoneOffsetMs(civil, nowDate.getTime());

        session.deadlineMs = civilDeadlineMs(
          session.targetDay,
          PREWARM_CATCHUP_END_MINUTES,
          offsetMs,
        );

        log("[Prewarm] Ventana nocturna agotada: catch-up hasta las 06:00", {
          targetDay: session.targetDay,
          attempts: session.attempts,
        });
      } else {
        closeSession(session, "catchup-deadline");
        return;
      }
    }

    /* El chequeo de DB NO consume intento: es un skip
       transitorio hasta que connectDB termine. */
    if (!checkDbReady()) {
      log("[Prewarm] Intento omitido: DB no conectada", {
        targetDay: session.targetDay,
      });

      return;
    }

    if (session.phase === "catchup") {
      session.catchupAttempts += 1;
    }

    state.inFlight = true;

    try {
      await runAttempt(session);
    } finally {
      state.inFlight = false;
    }
  }

  function getState() {
    return {
      enabled: state.enabled,
      configErrors: [...configErrors],
      inFlight: state.inFlight,
      session: state.session ? { ...state.session } : null,
      closedTargetDays: [...state.closedTargetDays],
    };
  }

  return { tick, getState };
}

/* =========================================================
   ARRANQUE EN PRODUCCION
   =========================================================

   Invocado desde index.js DENTRO del callback de
   app.listen: el servidor ya acepta conexiones cuando el
   primer tick corre (el loopback siempre esta disponible).

   Con PREWARM_ENABLED != "true" (default) NO hace nada.
========================================================= */

export function startPrewarmScheduler({ port = null } = {}) {
  if (process.env.PREWARM_ENABLED !== "true") {
    console.log("[Prewarm] Desactivado (PREWARM_ENABLED != true)");

    return null;
  }

  const scheduler = createPrewarmScheduler({
    env: process.env,
    port,
  });

  /* Configuracion invalida: error claro y scheduler
     inactivo (sin interval, sin ticks, sin peticiones). */
  const configErrors = scheduler.getState().configErrors;

  if (configErrors.length) {
    console.error("[Prewarm] Configuracion invalida: scheduler inactivo", {
      errors: configErrors,
    });

    return null;
  }

  /* Primer intento inmediato: cubre el reinicio del proceso
     dentro de las ventanas (recuperacion de una preparacion
     pendiente). */
  scheduler.tick();

  const timer = setInterval(() => {
    scheduler.tick();
  }, PREWARM_TICK_MS);

  console.log("[Prewarm] Scheduler activo", {
    timezone: process.env.PREWARM_TIMEZONE || DEFAULT_TIMEZONE,
    hour: process.env.PREWARM_HOUR || "23:30",
    scopes: process.env.PREWARM_SCOPES || "global",
    port: port ?? process.env.PORT ?? 5000,
  });

  return {
    stop: () => clearInterval(timer),
    scheduler,
  };
}
