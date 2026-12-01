/* =========================================================
   GAME FEATURES — CONFIGURACION CENTRAL DE JUEGOS
   =========================================================

   Flags que determinan si la generacion de contenido de los
   juegos puede usar campos especificos de MongoDB.

   PROPOSITO:
     - "achievements": uso de logros/titulos de jugadores en
       la generacion, seleccion y validacion de contenidos
       (grid-mixed y bingo). MongoDB tiene informacion
       INCOMPLETA sobre titulos/premios de algunos jugadores:
       se deja en false hasta completar los datos.

   COMPORTAMIENTO:
     - false (DEFAULT): los generadores excluyen objetivos,
       entidades y criterios que dependan de achievements.
       Los jugadores NUNCA se filtran por logros incompletos:
       siguen siendo elegibles por goles, partidos, asistencias,
       clubes, selecciones, ligas, pais, posicion, etc.
     - true: comportamiento original, identico al anterior.

   REACTIVACION: definir GAME_FEATURES_ACHIEVEMENTS=true en el
   entorno del backend (Railway) y reiniciar. NO requiere
   cambios de codigo.

   RELACION CON EL SCRAPER: los flags del scraper
   (UPDATE_ACHIEVEMENTS, etc.) gobiernan la POBLACION de la
   coleccion Achievement. Este flag gobierna el USO de esos
   datos en los juegos. Responsabilidades DIFERENTES: cambiar
   uno no cambia el otro.

   INVALIDACION DE CONTENIDO (ver identity.js): para los juegos
   dependientes (isAchievementDependentGame) la variante de
   features se incluye en la identidad diaria (variantKey), de
   modo que un contenido generado con la configuracion vieja
   NUNCA se sirve despues del flip: se genera una entrada nueva
   sin tocar ni borrar la anterior (no destructivo).
========================================================= */

/**
 * Juegos cuyo contenido depende de achievements.
 * Mantener sincronizado con la generacion (grid.js / bingo.js).
 */
const ACHIEVEMENT_DEPENDENT_GAMES = new Set(["grid-mixed", "bingo"]);

/**
 * Lectura perezosa del flag en cada invocacion: permite que
 * los tests alternen process.env sin reiniciar el proceso.
 * Solo el valor exacto "true" habilita la feature.
 */
export function isAchievementsEnabled() {
  return process.env.GAME_FEATURES_ACHIEVEMENTS === "true";
}

/**
 * Version de features usada como variantKey de la identidad
 * diaria de los juegos dependientes: "ach0" (deshabilitado,
 * default) o "ach1" (habilitado).
 */
export function getGameFeaturesVersion() {
  return isAchievementsEnabled() ? "ach1" : "ach0";
}

/**
 * true si el juego genera contenido que depende de achievements
 * y por lo tanto su identidad diaria debe cambiar al flippear
 * el flag (invalidacion de contenido cacheado).
 */
export function isAchievementDependentGame(gameType) {
  return ACHIEVEMENT_DEPENDENT_GAMES.has(
    typeof gameType === "string" ? gameType.trim().toLowerCase() : "",
  );
}
