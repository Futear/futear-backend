/* =========================================================
   IDENTIDAD DIARIA DE CONTENIDO GENERADO
   =========================================================

   Clave logica unica que define UNA sola version definitiva
   de contenido por juego:

     { context, scopeId, entityId, gameType, day, variantKey }

   Reglas:

   - day es el dayKey civil YYYY-MM-DD validado por el
     controlador (isCalendarDayKey).

   - No intervienen timestamps, orden del batch ni
     parametros de la peticion HTTP.

   - context/scopeId/entityId/gameType se normalizan
     para que todas las peticiones equivalentes consulten
     el mismo documento.

   - context global fuerza scopeId/entityId null.

   - Los juegos dependientes de achievements incorporan
     automaticamente la version de features vigente:
       ach0: achievements desactivados
       ach1: achievements activados

   - Bingo de context club incorpora una version adicional
     de su algoritmo de seleccion de jugadores.

     ach0-clubpool-v2
     ach1-clubpool-v2

     Esto evita reutilizar documentos generados antes de
     corregir la restriccion de jugadores por club.

   - Los documentos anteriores permanecen intactos.
     No se necesitan borrados ni migraciones.

   IMPORTANTE:
   Esta identidad participa del indice unico GameContentDay.
   Cualquier modificacion debe ser consistente en todas
   las rutas de consulta y persistencia.
========================================================= */

import { isCalendarDayKey } from "../selectContentByDay.js";

import {
  getGameFeaturesVersion,
  isAchievementDependentGame,
} from "../../../config/gameFeatures.js";

const VALID_CONTEXTS = new Set(["global", "club", "competition"]);

const BINGO_CLUB_POOL_VERSION = "clubpool-v2";

/**
 * Determina la variante automatica de contenido.
 *
 * Para Bingo de club se combina:
 * - version de achievements;
 * - version del filtro de jugadores por club.
 *
 * Los otros juegos mantienen sus variantes anteriores.
 */
function getAutomaticVariantKey(context, gameType) {
  if (context === "club" && gameType === "bingo") {
    return `${getGameFeaturesVersion()}-` + BINGO_CLUB_POOL_VERSION;
  }

  if (isAchievementDependentGame(gameType)) {
    return getGameFeaturesVersion();
  }

  return null;
}

/**
 * Devuelve la identidad normalizada del contenido diario,
 * o null si alguno de los campos exigidos es invalido.
 *
 * La validacion es defensiva: el controlador ya valida
 * los campos ISO/civil antes de llamar.
 */
export function buildDailyContentIdentity({
  context,
  gameType,
  scopeId = null,
  entityId = null,
  day,
  variantKey = null,
}) {
  const normalizedContext =
    typeof context === "string" ? context.trim().toLowerCase() : "";

  const normalizedGameType =
    typeof gameType === "string" ? gameType.trim().toLowerCase() : "";

  if (!VALID_CONTEXTS.has(normalizedContext) || !normalizedGameType) {
    return null;
  }

  if (!isCalendarDayKey(day)) {
    return null;
  }

  const isGlobal = normalizedContext === "global";

  const normalizedScopeId =
    !isGlobal && hasPlainValue(scopeId) ? String(scopeId) : null;

  const normalizedEntityId =
    !isGlobal && hasPlainValue(entityId) ? String(entityId) : null;

  // Una variante explicita del caller conserva prioridad.
  // De lo contrario se calcula automaticamente.
  const normalizedVariantKey = hasPlainValue(variantKey)
    ? String(variantKey).trim().toLowerCase()
    : getAutomaticVariantKey(normalizedContext, normalizedGameType);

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
 *
 * Uso: logs, correlacion entre store/orchestrator
 * y utilidades internas.
 *
 * La identidad del indice unico son los CAMPOS,
 * nunca este string.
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
