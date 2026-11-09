/* =========================================================
   IDENTIDAD DIARIA DE CONTENIDO GENERADO
   =========================================================

   Clave logica unica que define UNA sola version definitiva
   de contenido por juego:

     { context, scopeId, entityId, gameType, day, variantKey }

   Reglas (auditadas 2026-11):

     - day es el dayKey civil YYYY-MM-DD validado por el
       controlador (isCalendarDayKey). Define el ciclo de
       contenido NUEVO: cambia el dia -> cambia la clave ->
       se permite generacion.
     - No intervienen: timestamps, orden del batch ni ningun
       parametro de la peticion HTTP.
     - context/scopeId/entityId/gameType se normalizan
       (trim + minusculas, IDs como string canonico) de forma
       IDENTICA al modo de consulta, para que todas las
       peticiones del mismo juego caigan en el mismo
       documento.
     - context global fuerza scopeId/entityId null.

   Esta identidad es la clave del indice unico GameContentDay
   y NO debe cambiar una vez desplegada en produccion.
========================================================= */

import { isCalendarDayKey } from "../selectContentByDay.js";

const VALID_CONTEXTS = new Set([
  "global",
  "club",
  "competition",
]);

/**
 * Devuelve la identidad normalizada del contenido diario,
 * o null si alguno de los campos exigidos es invalido.
 *
 * La validacion es defensiva: el controlador ya valida los
 * campos ISO/civil antes de llamar. Si identity es null el
 * flujo responde sin contenido para ese juego (nada
 * aleatorio, nada persistido).
 */
export function buildDailyContentIdentity({
  context,
  gameType,
  scopeId = null,
  entityId = null,
  day,
  variantKey = null,
}) {
  const normalizedContext = typeof context === "string"
    ? context.trim().toLowerCase()
    : "";

  const normalizedGameType = typeof gameType === "string"
    ? gameType.trim().toLowerCase()
    : "";

  if (!VALID_CONTEXTS.has(normalizedContext) || !normalizedGameType) {
    return null;
  }

  if (!isCalendarDayKey(day)) {
    return null;
  }

  const isGlobal = normalizedContext === "global";

  const normalizedScopeId = !isGlobal && hasPlainValue(scopeId)
    ? String(scopeId)
    : null;

  const normalizedEntityId = !isGlobal && hasPlainValue(entityId)
    ? String(entityId)
    : null;

  const normalizedVariantKey = hasPlainValue(variantKey)
    ? String(variantKey).trim().toLowerCase()
    : null;

  return {
    context: normalizedContext,
    day,
    gameType: normalizedGameType,
    scopeId: normalizedScopeId,
    entityId: normalizedEntityId,
    variantKey: normalizedVariantKey,
  };
}

function hasPlainValue(value) {
  return value !== null && value !== undefined && String(value).trim() !== "";
}

/**
 * Clave legible y determinista de la identidad.
 * Uso: logs, correlacion entre store/orchestrator y solo
 * utilidades internas. La identidad del indice unico son
 * los CAMPOS, nunca este string.
 */
export function getDailyContentIdentityKey(identity) {
  if (!identity) {
    return "";
  }

  return [
    identity.context,
    identity.day,
    identity.gameType,
    identity.scopeId ?? "null",
    identity.entityId ?? "null",
    identity.variantKey ?? "null",
  ].join("|");
}
