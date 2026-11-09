/* =========================================================
   STORE IN-MEMORY PARA PRUEBAS (NO PRODUCCION)
   =========================================================

   Implementa EXACTAMENTE el contrato de
   dailyContentStore.js con la misma semantica operacional:

     - cada operacion es unica y atomica (JS: un solo turno
       de microtask, sin interleaving intra-operacion)
     - las condiciones de filtro (identity + status +
       claimOwner + vigencia) se evaluan sobre el documento
       PREVIO, identico al match de Mongo
     - el mapa por identidad emula el indice unico

   LIMITACION DECLARADA (ver informe):
     el race real de Mongo (duplicate key entre upserts
     concurrentes, atomicidad entre documentos) NO se
     simula; la validacion correspondiente se hace en un
     entorno Mongo aislado con el procedimiento del informe.

   Metadatos: counters por operacion para los tests y
   snapshot de documentos para asserts.
========================================================= */

export function createInMemoryDailyStore() {
  /* docs: identityKey -> documento */
  const docs = new Map();
  let nextDocId = 1;

  const counters = {
    getByIdentity: 0,
    acquireClaimOrObserve: 0,
    stealExpiredClaim: 0,
    publishReady: 0,
    releaseClaim: 0,
    abandonClaim: 0,
    deleteFailedByIdentity: 0,
    deleteInvalidReady: 0,
  };

  function identityKeyStable(identity) {
    return [
      identity.context,
      identity.day,
      identity.gameType,
      identity.scopeId ?? "null",
      identity.entityId ?? "null",
      identity.variantKey ?? "null",
    ].join("|");
  }

  function findDoc(identity) {
    return docs.get(identityKeyStable(identity)) || null;
  }

  return {
    counters,

    /* Helper de tests: acceso crudo a los documentos */
    get _documentsByKeys() {
      return [...docs.keys()];
    },

    _getDoc(identity) {
      return findDoc(identity);
    },

    _insertDoc(identity, fields) {
      const key = identityKeyStable(identity);

      if (docs.has(key)) {
        throw new Error("EMULATED_DUPLICATE_KEY");
      }

      const doc = {
        _id: `mem-${nextDocId++}`,
        context: identity.context,
        day: identity.day,
        gameType: identity.gameType,
        scopeId: identity.scopeId ?? null,
        entityId: identity.entityId ?? null,
        variantKey: identity.variantKey ?? null,
        status: fields.status ?? "pending",
        content: fields.content ?? null,
        claimOwner: fields.claimOwner ?? null,
        claimExpiresAt: fields.claimExpiresAt ?? null,
        attempts: fields.attempts ?? 0,
        lastError: fields.lastError ?? null,
        completedAt: fields.completedAt ?? null,
      };

      docs.set(key, doc);

      return doc;
    },

    getByIdentity: async (identity) => {
      counters.getByIdentity++;

      return findDoc(identity);
    },

    acquireClaimOrObserve: async (identity, { owner, leaseUntil, now }) => {
      counters.acquireClaimOrObserve++;

      const existing = findDoc(identity);

      if (!existing) {
        /* Semantica del upsert Mongo con $setOnInsert:
           insert de pending CON RESERVA. El emulate del
           indice unico impide el duplicado. */
        const inserted = {
          context: identity.context,
          day: identity.day,
          gameType: identity.gameType,
          scopeId: identity.scopeId ?? null,
          entityId: identity.entityId ?? null,
          variantKey: identity.variantKey ?? null,
          status: "pending",
          content: null,
          claimOwner: owner,
          claimExpiresAt: leaseUntil,
          attempts: 1,
          lastError: null,
          completedAt: null,
        };

        docs.set(identityKeyStable(identity), inserted);

        return { kind: "acquired" };
      }

      if (existing.status === "ready" && existing.content) {
        return { kind: "ready", doc: existing };
      }

      if (
        existing.status === "pending" &&
        existing.claimOwner === owner &&
        existing.claimExpiresAt !== null &&
        existing.claimExpiresAt > now
      ) {
        return { kind: "acquired" };
      }

      return { kind: "busy", doc: existing };
    },

    stealExpiredClaim: async (identity, { owner, leaseUntil, now }) => {
      counters.stealExpiredClaim++;

      const doc = findDoc(identity);

      if (
        !doc ||
        doc.status !== "pending" ||
        doc.claimExpiresAt === null ||
        doc.claimExpiresAt > now
      ) {
        return { kind: "busy" };
      }

      doc.claimOwner = owner;
      doc.claimExpiresAt = leaseUntil;
      doc.attempts += 1;

      return { kind: "acquired", doc };
    },

    publishReady: async (identity, { owner, content }) => {
      counters.publishReady++;

      const doc = findDoc(identity);

      if (!doc || doc.status !== "pending" || doc.claimOwner !== owner) {
        return null;
      }

      doc.status = "ready";
      doc.content = content;
      doc.completedAt = Date.now();
      doc.claimOwner = null;
      doc.claimExpiresAt = null;

      return doc;
    },

    releaseClaim: async (identity, { owner, error }) => {
      counters.releaseClaim++;

      const doc = findDoc(identity);

      if (!doc || doc.status !== "pending" || doc.claimOwner !== owner) {
        return false;
      }

      doc.status = "failed";
      doc.lastError = error;
      doc.completedAt = Date.now();
      doc.claimOwner = null;
      doc.claimExpiresAt = null;

      return true;
    },

    abandonClaim: async (identity, { owner }) => {
      counters.abandonClaim++;

      const doc = findDoc(identity);

      if (!doc || doc.status !== "pending" || doc.claimOwner !== owner) {
        return false;
      }

      docs.delete(identityKeyStable(identity));

      return true;
    },

    deleteFailedByIdentity: async (identity) => {
      counters.deleteFailedByIdentity++;

      const doc = findDoc(identity);

      if (!doc || doc.status !== "failed") {
        return false;
      }

      docs.delete(identityKeyStable(identity));

      return true;
    },

    deleteInvalidReady: async (identity) => {
      counters.deleteInvalidReady++;

      const doc = findDoc(identity);

      if (!doc || doc.status !== "ready" || doc.content) {
        return false;
      }

      docs.delete(identityKeyStable(identity));

      return true;
    },
  };
}
