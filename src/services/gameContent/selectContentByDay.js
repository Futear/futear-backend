/**
 * Fecha base ABSOLUTA de la rotación.
 * Nunca cambiar una vez en producción.
 * Define el día 0 de todas las rotaciones.
 */
const CONTENT_ROTATION_START_DATE = "2026-07-21";

function daysBetween(startDate, currentDate) {
  const start = new Date(`${startDate}T00:00:00`);
  const current = new Date(`${currentDate}T00:00:00`);

  start.setHours(0, 0, 0, 0);
  current.setHours(0, 0, 0, 0);

  return Math.floor((current.getTime() - start.getTime()) / 86400000);
}

export function selectContentByDay(contents, dayKey) {
  if (!contents?.length) {
    return null;
  }

  // 🔒 Orden estable y explícito
  const sortedContents = [...contents].sort((a, b) => a.order - b.order);

  const daysPassed = daysBetween(CONTENT_ROTATION_START_DATE, dayKey);

  const index = daysPassed % sortedContents.length;

  return sortedContents[index];
}
