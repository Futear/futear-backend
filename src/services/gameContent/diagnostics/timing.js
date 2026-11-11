/* =========================================================
   HELPERS DE INSTRUMENTACION (solo lectura del reloj)
   =========================================================

   Duraciones con performance.now() (monotónico, no depende
   del reloj del sistema). Cero dependencias, cero consultas
   y cero mutaciones: seguro para usar dentro de cualquier
   generador sin alterar resultados.

   elapsedMs(null/undefined) devuelve 0 en vez de NaN para
   que un log nunca falle por un timer no iniciado.

   Identificador de diagnostico: 8 hex derivados de un UUID,
   sin datos del cliente ni secretos. Sirve para correlacionar
   los logs de UNA MISMA solicitud batch (ej. el par
   observado 504 -> 200: cada solicitud tiene su id).
========================================================= */

import { randomUUID } from "node:crypto";

export function now() {
  return performance.now();
}

export function elapsedMs(startedAt) {
  if (!Number.isFinite(startedAt)) {
    return 0;
  }

  return Math.round(performance.now() - startedAt);
}

export function createShortRequestId() {
  return randomUUID().slice(0, 8);
}
