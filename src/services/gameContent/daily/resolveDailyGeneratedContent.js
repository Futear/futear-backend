/* =========================================================
   ORQUESTADOR DE GENERACION UNICA DE CONTENIDO DIARIO
   =========================================================

   Garantiza que para (context, scopeId, entityId, gameType,
   day, variantKey) exista EXACTAMENTE UNA generacion al dia
   y que TODAS las peticiones reciban el MISMO snapshot.

   Resumen del protocolo (ver dailyContentStore.js):

     1. Snapshot ready existe? -> se devuelve TAL CUAL.
        (Sin regenerar, sin rehidratar, sin re-aleatorizar.)
     2. No existe? -> reserva atomica Mongo (upsert unique).
        SOLO el ganador del upsert ejecuta el generador.
     3. Los perdedores ESPERAN de forma ACOTADA (deadline +
        polling finito) el snapshot publicado. Nunca esperan
        mas de WAIT_TOTAL_MS y nunca devuelven contenido
        propio aleatorio: o devuelven el snapshot definitivo,
        o omiten el juego (comportamiento ya previsto por el
        controlador).
     4. El generador falla? -> la reserva se libera como
        failed (o abandon) y el PROXIMO request reintenta.
        Nunca queda bloqueada para siempre.
     5. Reserva vencida (proceso muerto)? -> puede ser robada
        por el proximo request (stealExpiredClaim). Un
        propietario viejo no puede publicar sobre un
        resultado nuevo (filtro claimOwner + status pending).

   Timeout del Content Worker (8 s):
     - WAIT_TOTAL_MS = 7000 deja margen de respuesta ante la
       primera generacion ya en curso: si el generador esta
       activo dentro del lease, el request espera el minimo
       (deadline, worker timeout) y omite el juego solo si
       el snapshot no llego; el snapshot SIEMPRE se publica
       y el siguiente request lo sirve desde Mongo.
     - request abortado por el worker NO mata la generacion:
       el proceso Node termina de generar y publicar; el
       usuario reintenta y recibe el snapshot definitivo.
========================================================= */

import { getDailyContentIdentityKey } from "./identity.js";

/* Duracion de la reserva de generacion. Debe superar el peor
   tiempo de generador (aggregates Mongo + reads) con margen;
   no depende del TTL del worker sino de la logica de robo. */
export const DEFAULT_LEASE_MS = 60 * 1000;

/* Espera maxima de un perdedor de la reserva. */
export const DEFAULT_WAIT_TOTAL_MS = 7000;

/* Intervalo de polling de los perdedores. */
export const DEFAULT_POLL_MS = 250;

function hasValidSnapshot(doc) {
  const content = doc?.content;

  return Boolean(content) && typeof content === "object";
}

export async function resolveDailyGeneratedContent({
  store,
  identity,
  owner,
  generate,
  now = () => Date.now(),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  leaseMs = DEFAULT_LEASE_MS,
  waitTotalMs = DEFAULT_WAIT_TOTAL_MS,
  pollMs = DEFAULT_POLL_MS,
}) {
  if (!store || !identity || typeof generate !== "function" || !owner) {
    console.error(
      "[DailyContent] Argumentos invalidos",
      { identity, hasStore: Boolean(store), hasGenerate: typeof generate === "function", hasOwner: Boolean(owner) },
    );

    return null;
  }

  const identityKey = getDailyContentIdentityKey(identity);

  /* =====================================================
     1. SNAPSHOT DEFINITIVO EXISTENTE
     ===================================================== */

  let existing = await store.getByIdentity(identity);

  if (existing && existing.status === "ready") {
    if (hasValidSnapshot(existing)) {
      return existing.content;
    }

    /* Defensivo: ready sin contenido no debe ocurrir;
       liberarlo permite regenerar en el proximo paso. */
    await store.deleteInvalidReady(identity);

    existing = null;
  }

  /* Un failed previo NO bloquea: se elimina para volver
     a reclamar (requerimiento: ningun bloqueo permanente). */
  if (existing && existing.status === "failed") {
    await store.deleteFailedByIdentity(identity);

    existing = null;
  }

  /* =====================================================
     2. RESERVA ATOMICA
     ===================================================== */

  const observation = await store.acquireClaimOrObserve(identity, {
    owner,
    leaseUntil: now() + leaseMs,
    now: now(),
  });

  if (observation.kind === "ready" && hasValidSnapshot(observation.doc)) {
    /* Otro request publico el snapshot entre la lectura
       inicial y el reclamo. */
    return observation.doc.content;
  }

  if (observation.kind === "acquired") {
    return await runGeneration({
      store,
      identity,
      identityKey,
      owner,
      generate,
    });
  }

  /* =====================================================
     3. ESPERA ACOTADA DE LOS PERDEDORES DE LA RESERVA
     ===================================================== */

  const deadlineMs = now() + waitTotalMs;

  while (now() < deadlineMs) {
    await sleep(pollMs);

    const waiterDoc = await store.getByIdentity(identity);

    if (!waiterDoc || waiterDoc.status === "failed") {
      /* La reserva se libero: sale del polling para el
         reclamo de recuperacion, si aun hay plazo. */
      break;
    }

    if (waiterDoc.status === "ready" && hasValidSnapshot(waiterDoc)) {
      return waiterDoc.content;
    }

    const claimExpired =
      waiterDoc.status === "pending" &&
      waiterDoc.claimExpiresAt &&
      new Date(waiterDoc.claimExpiresAt).getTime() <= now();

    if (claimExpired) {
      break;
    }
  }

  /* =====================================================
     4. RECUPERACION ACOTADA (sin bloqueo permanente)
     ===================================================== */

  /* 4.a Registro failed aterrizado durante la espera. */
  if (await store.deleteFailedByIdentity(identity)) {
    const recovery = await store.acquireClaimOrObserve(identity, {
      owner,
      leaseUntil: now() + leaseMs,
      now: now(),
    });

    if (recovery.kind === "ready" && hasValidSnapshot(recovery.doc)) {
      return recovery.doc.content;
    }

    if (recovery.kind === "acquired") {
      return await runGeneration({ store, identity, identityKey, owner, generate });
    }
  }

  /* 4.b Reserva vencida (proceso generador muerto). */
  const steal = await store.stealExpiredClaim(identity, {
    owner,
    leaseUntil: now() + leaseMs,
    now: now(),
  });

  if (steal.kind === "acquired") {
    return await runGeneration({ store, identity, identityKey, owner, generate });
  }

  /* Alguien sigue generando dentro de su lease y no se
     alcanzo el snapshot dentro del plazo: se OMITE el juego
     en esta respuesta (nunca contenido propio aleatorio). */
  console.warn("[DailyContent] Espera agotada sin snapshot", {
    identityKey,
    waitTotalMs,
  });

  return null;
}

/* =========================================================
   FLUJO DEL PROPIETARIO DE LA RESERVA
   ========================================================= */

async function runGeneration({
  store,
  identity,
  identityKey,
  owner,
  generate,
}) {
  try {
    const content = await generate();

    if (!content) {
      /* Generador sin resultado: abandono limpio (no failed
         repetitivo para un gameType invalido). El proximo
         request empieza desde cero. */
      await store.abandonClaim(identity, { owner });

      return null;
    }

    const published = await store.publishReady(identity, { owner, content });

    if (published) {
      return published.content;
    }

    /* La reserva ya no es nuestra (fue robada/publicada por
       otro proceso). Devolver el resultado DEFINITIVO si
       existe; nunca contenido propio.       existe; nunca contenido propio. */
    const finalDoc = await store.getByIdentity(identity);

    if (finalDoc && finalDoc.status === "ready" && hasValidSnapshot(finalDoc)) {
      return finalDoc.content;
    }

    console.warn("[DailyContent] Publicacion perdida sin snapshot", {
      identityKey,
    });

    return null;
  } catch (generationError) {
    /* Fallo del generador: liberar la reserva (failed) para
       que el proximo request pueda reintentar. */
    try {
      const released = await store.releaseClaim(identity, {
        owner,
        error: generationError?.message || String(generationError),
      });

      if (!released) {
        console.warn("[DailyContent] No se libero la reserva al fallar", {
          identityKey,
        });
      }
    } catch (releaseError) {
      console.error("[DailyContent] Error liberando reserva", {
        identityKey,
        message: releaseError?.message,
      });
    }

    console.error("[DailyContent] Generacion fallo", {
      identityKey,
      message: generationError?.message,
    });

    return null;
  }
}
