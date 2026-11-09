/* =========================================================
   STORE MONGODB PARA CONTENIDO DIARIO GENERADO
   =========================================================

   Contrato que consume resolveDailyGeneratedContent.
   Cada operacion del contrato esta mapeada a una
   operacion ATOMICA de MongoDB (findOne*, upsert con filtro
   de identidad) para que DOS procesos nunca generen dos
   contenidos distintos para la misma clave.

   Semantica de la reserva:
     1. acquireClaimOrObserve
        - upsert. Si NO hay documento: se inserta un pending
          CON LA RESERVA del llamador ($setOnInsert + filtro
          = identidad, el upsert en Mongo es atomico y el
          indice unico impide duplicados) -> el llamador es
          el UNICO generador.
        - Si hay documento: se devuelve SIN modificarlo
          ($setOnInsert no toca documentos existentes).
        - E11000 (upsert perdido en carrera): otro proceso
          gano la insercion -> read-after-conflict del
          documento ganador (pending -> busy, ready ->
          snapshot). JAMAS genera contenido propio.
     2. stealExpiredClaim: solo sobrescribe claim cuando
        status pending Y claimExpiresAt <= now. Asi una
        reserva abandonada (proceso muerto) se recupera, y
        una activa NUNCA.
     3. publishReady: solo escribe si status pending Y
        claimOwner = owner. Un propietario obsoleto cuyo
        claim fue robado NO puede sobrescribir resultados
        nuevos.
     4. releaseClaim / abandonClaim: liberan la reserva
        (failed con motivo / borrado limpio). Ningun estado
        fallido bloquea para siempre.
========================================================= */

import GameContentDay from "../../../models/GameContentDay.js";

/* =========================================================
   DUPLICATE KEY (E11000) EN UPSERTS CONCURRENTES
   =========================================================

   MongoDB puede terminar un upsert concurrente con
   duplicate key (E11000) AUN con indice unico: significa
   que OTRO proceso gano la insercion del mismo
   documento.

   NO es un fallo de generacion: el ganador dejo una
   reserva pending o un snapshot ready que DEBE poder
   observarse. Solo este error (por codigo) se trata aqui;
   los demas errores de Mongo se relanzan.
========================================================= */

export function isMongoDuplicateKeyError(error) {
  const code = error?.code;

  if (code === 11000) {
    return true;
  }

  /* Algunos drivers lo reportan como MongoServerError con
     el detalle en message (sin code propagonaldo). */
  return (
    error?.name === "MongoServerError" &&
    String(error?.message || "").includes("E11000")
  );
}

function buildIdentityFilter(identity) {
  return {
    context: identity.context,
    day: identity.day,
    gameType: identity.gameType,
    scopeId: identity.scopeId ?? null,
    entityId: identity.entityId ?? null,
    variantKey: identity.variantKey ?? null,
  };
}

export function getDailyContentStore() {
  return {
    /* -----------------------------------------------------
       Lectura de snapshot definitivo.
       Mongo: findOne(identityFilter)
    ----------------------------------------------------- */
    getByIdentity: async (identity) => {
      return GameContentDay.findOne(buildIdentityFilter(identity))
        .lean();
    },

    /* -----------------------------------------------------
       Reserva atomica / observacion.
       Mongo: findOneAndUpdate(identityFilter, { $setOnInsert },
                               { upsert: true, returnDocument: "before" })
    ----------------------------------------------------- */
    acquireClaimOrObserve: async (identity, { owner, leaseUntil, now }) => {
      let existing;

      try {
        existing = await GameContentDay.findOneAndUpdate(
        buildIdentityFilter(identity),
        {
          $setOnInsert: {
            ...buildIdentityFilter(identity),
            status: "pending",
            content: null,
            claimOwner: owner,
            claimExpiresAt: new Date(leaseUntil),
            attempts: 1,
            lastError: null,
          },
        },
        {
          upsert: true,
          returnDocument: "before",
        },
      ).lean();
      } catch (claimError) {
        /* Upsert perdido por carrera E11000: otro proceso
           gano la insercion. NO es fallo de generacion ni
           dispara una segunda generacion: read-after-conflict
           sobre el documento ganador (pending -> busy; ready
           -> snapshot definitivo). Solo se captura el codigo
           11000; los demas errores de Mongo se relanzan. */
        if (!isMongoDuplicateKeyError(claimError)) {
          throw claimError;
        }

        const winner = await GameContentDay.findOne(
          buildIdentityFilter(identity),
        ).lean();

        if (winner && winner.status === "ready" && winner.content) {
          return { kind: "ready", doc: winner };
        }

        return { kind: "busy", doc: winner || null };
      }

      if (!existing) {
        /* Insert -> somos el UNICO propietario de la
           reserva (el indice unico garantiza que solo
           este upsert pudo insertar) */
        return { kind: "acquired" };
      }

      if (existing.status === "ready" && existing.content) {
        return { kind: "ready", doc: existing };
      }

      if (
        existing.status === "pending" &&
        existing.claimOwner === owner &&
        existing.claimExpiresAt &&
        new Date(existing.claimExpiresAt).getTime() > now
      ) {
        /* Reintento dentro del MISMO propietario con
           reserva vigente: retomar generacion. */
        return { kind: "acquired" };
      }

      return { kind: "busy", doc: existing };
    },

    /* -----------------------------------------------------
       Robo de reserva VENCIDA.
       Mongo: findOneAndUpdate(identityFilter + status pending
                               + claimExpiresAt <= now, ...)
    ----------------------------------------------------- */
    stealExpiredClaim: async (identity, { owner, leaseUntil, now }) => {
      const claimed = await GameContentDay.findOneAndUpdate(
        {
          ...buildIdentityFilter(identity),
          status: "pending",
          claimExpiresAt: { $ne: null, $lte: new Date(now) },
        },
        {
          $set: {
            claimOwner: owner,
            claimExpiresAt: new Date(leaseUntil),
          },
          $inc: { attempts: 1 },
        },
        { returnDocument: "after" },
      ).lean();

      if (!claimed) {
        return { kind: "busy" };
      }

      return { kind: "acquired", doc: claimed };
    },

    /* -----------------------------------------------------
       Publicacion atomica del snapshot definitivo.
       Mongo: findOneAndUpdate(identityFilter + status pending
                               + claimOwner = owner, ...)
    ----------------------------------------------------- */
    publishReady: async (identity, { owner, content }) => {
      const published = await GameContentDay.findOneAndUpdate(
        {
          ...buildIdentityFilter(identity),
          status: "pending",
          claimOwner: owner,
        },
        {
          $set: {
            status: "ready",
            content,
            completedAt: new Date(),
            claimOwner: null,
            claimExpiresAt: null,
          },
        },
        { returnDocument: "after" },
      ).lean();

      return published && published.status === "ready" && published.content
        ? published
        : null;
    },

    /* -----------------------------------------------------
       Fallo del generador: liberar reserva como failed.
       Mongo: findOneAndUpdate(identityFilter + status pending
                               + claimOwner = owner, ...)
    ----------------------------------------------------- */
    releaseClaim: async (identity, { owner, error }) => {
      const released = await GameContentDay.findOneAndUpdate(
        {
          ...buildIdentityFilter(identity),
          status: "pending",
          claimOwner: owner,
        },
        {
          $set: {
            status: "failed",
            lastError: error,
            completedAt: new Date(),
            claimOwner: null,
            claimExpiresAt: null,
          },
        },
        { returnDocument: "after" },
      );

      return Boolean(released);
    },

    /* -----------------------------------------------------
       Generacion sin contenido (generador null): abandono
       LIMPIO de la reserva para no dejar pending colgado.
       Mongo: findOneAndDelete(identityFilter + pending + owner)
    ----------------------------------------------------- */
    abandonClaim: async (identity, { owner }) => {
      const deleted = await GameContentDay.findOneAndDelete({
        ...buildIdentityFilter(identity),
        status: "pending",
        claimOwner: owner,
      });

      return Boolean(deleted);
    },

    /* -----------------------------------------------------
       Reintento tras failed: borrar el registro fallido.
       Mongo: findOneAndDelete(identityFilter + status failed)
    ----------------------------------------------------- */
    deleteFailedByIdentity: async (identity) => {
      const deleted = await GameContentDay.findOneAndDelete({
        ...buildIdentityFilter(identity),
        status: "failed",
      });

      return Boolean(deleted);
    },

    /* -----------------------------------------------------
       Snapshot ready pero malformado (defensivo): liberar
       para regeneracion del dia en el proximo request.
       Mongo: findOneAndDelete(identityFilter + ready + content null)
    ----------------------------------------------------- */
    deleteInvalidReady: async (identity) => {
      const deleted = await GameContentDay.findOneAndDelete({
        ...buildIdentityFilter(identity),
        status: "ready",
        content: null,
      });

      return Boolean(deleted);
    },
  };
}
