/**
 * VENTANA DE DIAS CIVILES PERMITIDA PARA EL `day` DEL BATCH.
 *
 * Proteccion contra enumeracion de fechas: cada identidad
 * (context, day, gameType, scopeId, entityId) sin snapshot
 * dispara generacion y persistencia en GameContentDay. Sin
 * ventana, un cliente puede pedir miles de fechas pasadas o
 * futuras y forzar escrituras ilimitadas.
 *
 * La ventana DEFAULT (hoy - 1 .. hoy + 2, civil en
 * America/Argentina/Buenos_Aires) respeta:
 *
 *   - El localDay de cualquier visitante (max +/- 1 dia
 *     civil respecto de la referencia).
 *   - El cambio de dia (tolerancia de 1 dia atrasado).
 *   - El pre-warm, que prepara el dia siguiente (23:30 BA).
 *
 * Los dias se comparan con aritmetica CIVIL (Date.UTC de los
 * campos leidos del string), igual que selectContentByDay:
 * NO depende del huso horario del servidor ni de DST.
 *
 * La referencia "hoy" se calcula con Intl en la TZ de la
 * config de contenido, NO con el reloj local del server.
 *
 * CONTENT_DAY_WINDOW_PAST_DAYS / CONTENT_DAY_WINDOW_FUTURE_DAYS
 * (config de operador, mismo nivel que DEBUG_LOGS) permiten
 * ampliar la ventana para pruebas locales. NO es un bypass
 * HTTP: solo afecta al proceso que las define.
 */

const DEFAULT_TIME_ZONE = "America/Argentina/Buenos_Aires";

export const DEFAULT_PAST_DAYS = 1;
export const DEFAULT_FUTURE_DAYS = 2;

/* Numerador civil: dias absolutos desde epoch para un
   dayKey YYYY-MM-DD. Formato invalido -> null. */
function dayKeyToCivilDayNum(dayKey) {
  if (typeof dayKey !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(dayKey)) {
    return null;
  }

  return (
    Date.UTC(
      Number(dayKey.slice(0, 4)),
      Number(dayKey.slice(5, 7)) - 1,
      Number(dayKey.slice(8, 10)),
    ) / 86400000
  );
}

/**
 * Dia civil YYYY-MM-DD del instante `nowMs` en `timeZone`.
 * Independiente del huso horario local del servidor.
 */
export function getZoneDayKey(nowMs, timeZone = DEFAULT_TIME_ZONE) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(nowMs));

  const get = (type) =>
    parts.find((part) => part.type === type)?.value ?? "";

  return `${get("year")}-${get("month")}-${get("day")}`;
}

/**
 * Ventana leida de env en CADA request (los tests la setean
 * antes de importar el controller). Valores invalidos o
 * negativos -> defaults.
 */
export function resolveDayWindowFromEnv(env = process.env) {
  const past = Number.parseInt(env.CONTENT_DAY_WINDOW_PAST_DAYS ?? "", 10);
  const future = Number.parseInt(
    env.CONTENT_DAY_WINDOW_FUTURE_DAYS ?? "",
    10,
  );

  return {
    pastDays:
      Number.isFinite(past) && past >= 0 ? past : DEFAULT_PAST_DAYS,
    futureDays:
      Number.isFinite(future) && future >= 0 ? future : DEFAULT_FUTURE_DAYS,
  };
}

/**
 * true solo si `dayKey` esta dentro de la ventana civil
 * [hoy - pastDays, hoy + futureDays] en `timeZone`.
 * `nowMs` es epoch ms (Date.now(), NO el performance.now()
 * de diagnostics/timing).
 */
export function isDayKeyWithinAllowedWindow(
  dayKey,
  nowMs,
  {
    pastDays = DEFAULT_PAST_DAYS,
    futureDays = DEFAULT_FUTURE_DAYS,
    timeZone = DEFAULT_TIME_ZONE,
  } = {},
) {
  const dayNum = dayKeyToCivilDayNum(dayKey);

  if (dayNum === null) {
    return false;
  }

  const todayNum = dayKeyToCivilDayNum(getZoneDayKey(nowMs, timeZone));

  if (todayNum === null) {
    return false;
  }

  const diff = dayNum - todayNum;

  return diff >= -pastDays && diff <= futureDays;
}
