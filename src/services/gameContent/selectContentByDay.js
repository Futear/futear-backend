/**
 * Fecha base ABSOLUTA de la rotación.
 * Nunca cambiar una vez en producción.
 * Define el día 0 de todas las rotaciones.
 */
const CONTENT_ROTATION_START_DATE = "2026-08-17";

/**
 * Valida YYYY-MM-DD y existencia real del día calendario
 * (rechaza 2026-02-30, 2025-02-29, meses/fuera de rango).
 *
 * Compartida con resolveBatchGameContent (HTTP 400). Esto NO
 * depende del huso horario del servidor: solo calendario civil.
 */
export function isCalendarDayKey(dayKey) {
  if (typeof dayKey !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(dayKey)) {
    return false;
  }

  const year = Number(dayKey.slice(0, 4));
  const month = Number(dayKey.slice(5, 7));
  const day = Number(dayKey.slice(8, 10));

  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }

  const probe = new Date(Date.UTC(year, month - 1, day));

  return (
    probe.getUTCFullYear() === year &&
    probe.getUTCMonth() === month - 1 &&
    probe.getUTCDate() === day
  );
}

/**
 * Diferencia en días CIVILES entre dos claves YYYY-MM-DD.
 *
 * IMPORTANTE (DST):
 *   Se opera con aritmética de calendario (Date.UTC de los
 *   campos civil leídos del string), NO con instantes locales
 *   del servidor. La versión anterior parseaba ambos strings
 *   como medianoches locales del servidor y dividía por ms:
 *   en servidores con zona con horario de verano, un rango
 *   que cruza una transición DST daba un desvío de ±1 día.
 *
 *   "2026-08-17" -> "2027-06-01" son exactamente 288 días
 *   civiles, independientemente del reloj del servidor.
 */
function daysBetween(startDayKey, currentDayKey) {
  const startDayNum = civilDayNum(startDayKey);
  const currentDayNum = civilDayNum(currentDayKey);

  if (startDayNum === null || currentDayNum === null) {
    return NaN;
  }

  return currentDayNum - startDayNum;
}

function civilDayNum(dayKey) {
  if (!isCalendarDayKey(dayKey)) {
    return null;
  }

  const year = Number(dayKey.slice(0, 4));
  const month = Number(dayKey.slice(5, 7));
  const day = Number(dayKey.slice(8, 10));

  return Date.UTC(year, month - 1, day) / 86400000;
}

/**
 * Selección determinística de contenido por día YYYY-MM-DD
 * (el día lo aporta el cliente para respetar las 00:00 locales
 * de cada usuario).
 */
export function selectContentByDay(contents, dayKey) {
  if (!contents?.length) {
    return null;
  }

  if (!isCalendarDayKey(dayKey)) {
    return null;
  }

  // 🔒 Orden estable y explícito
  const sortedContents = [...contents].sort((a, b) => a.order - b.order);

  const daysPassed = daysBetween(CONTENT_ROTATION_START_DATE, dayKey);

  const index = daysPassed % sortedContents.length;

  return sortedContents[index];
}
