/* =========================================================
   TOKEN INTERNO DEL BATCH DE CONTENIDO (X-Futear-Internal)

   Protege GET /api/game-contents/batch contra solicitudes
   directas al origen (Railway) que eviten Cloudflare. Es una
   capa ADICIONAL a Cloudflare Access en el Worker de prueba:
   Access protege el borde publico; este token protege el
   origen.

   CONFIGURACION (solo variables de entorno del servidor):
     - CONTENT_INTERNAL_TOKEN       secreto compartido con
                                    los Workers (server-only).
     - CONTENT_INTERNAL_TOKEN_MODE  "enforce" (default) |
                                    "off" (emergencia).

   Solo "off" exacto desactiva la verificacion; cualquier
   otro valor (ausente, invalido, mayusculas) queda en
   enforce: fail-safe.

   COMPORTAMIENTO:
     - Sin header o token incorrecto -> 401, sin ejecutar el
       controlador (cero consultas a MongoDB/generacion).
     - En enforce con secreto ausente/vacio -> 503 fail
       closed: el endpoint NUNCA se sirve sin proteccion.
     - Modo off -> pasa sin verificar (rollback explicito).

   SEGURIDAD:
     - Comparacion con crypto.timingSafeEqual y guarda de
       longitud previa (sin excepcion por longitudes
       distintas, sin fuga por tiempo).
     - Nunca se registran el token, el header recibido ni
       credenciales: los mensajes de log solo nombran la
       variable de entorno faltante.
========================================================= */

import { timingSafeEqual } from "node:crypto";

const HEADER_NAME = "x-futear-internal";

const MODE_ENFORCE = "enforce";
const MODE_OFF = "off";

/* Solo "off" exacto desactiva la proteccion. */
function normalizeMode(mode) {
  return mode === MODE_OFF ? MODE_OFF : MODE_ENFORCE;
}

function readEnvToken() {
  const raw = process.env.CONTENT_INTERNAL_TOKEN;

  return typeof raw === "string" ? raw : "";
}

/* Comparacion en tiempo constante con guarda de longitud.
   Exportada para pruebas unitarias de la comparacion. */
export function safeTokenEquals(received, expected) {
  if (typeof received !== "string" || typeof expected !== "string") {
    return false;
  }

  if (expected === "" || received === "") {
    return false;
  }

  const receivedBuffer = Buffer.from(received, "utf8");
  const expectedBuffer = Buffer.from(expected, "utf8");

  /* timingSafeEqual exige longitudes iguales: se comprueba
     antes para no lanzar (y sin comparar contenido cuando
     las longitudes ya difieren). */
  if (receivedBuffer.length !== expectedBuffer.length) {
    return false;
  }

  return timingSafeEqual(receivedBuffer, expectedBuffer);
}

export function createContentInternalTokenGuard({
  token,
  mode,
  log = console.error,
} = {}) {
  let missingSecretReported = false;

  function middleware(req, res, next) {
    /* La configuracion se resuelve por peticion: permite
       pasar a "off" via env sin redeploy (emergencia) y
       evita leer process.env antes de que dotenv cargue. */
    const activeMode = normalizeMode(
      mode ?? process.env.CONTENT_INTERNAL_TOKEN_MODE,
    );

    if (activeMode === MODE_OFF) {
      return next();
    }

    const expected =
      typeof token === "string" ? token : readEnvToken();

    /* Secreto de servidor ausente o vacio: FAIL CLOSED.
       No se sirve el endpoint y no se ejecuta el
       controlador. El aviso se emite una sola vez por
       proceso y no contiene ningun valor sensible. */
    if (expected.trim() === "") {
      if (!missingSecretReported) {
        missingSecretReported = true;

        log(
          "[internal-token] CONTENT_INTERNAL_TOKEN ausente o " +
            "vacio en modo enforce: las solicitudes al batch " +
            "se rechazan con 503 hasta configurarlo.",
        );
      }

      res.set("Cache-Control", "no-store");

      return res.status(503).json({
        error: "internal_auth_not_configured",
      });
    }

    const received = req.headers?.[HEADER_NAME];

    /* 401 identico para token ausente e incorrecto: no se
       revela cual de los dos fallo. */
    if (!safeTokenEquals(received, expected)) {
      res.set("Cache-Control", "no-store");

      return res.status(401).json({
        error: "Unauthorized",
      });
    }

    return next();
  }

  return middleware;
}
