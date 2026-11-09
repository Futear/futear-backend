/* =========================================================
   HARNESS GameContentDay PARA TESTS (NO PRODUCCION)
   =========================================================

   Reemplaza (in-memory) las statics de Mongoose que usa
   dailyContentStore.js y el controlador:

     - findOne            (findOne(filter).lean())
     - findOneAndUpdate    (filters + $set/$inc/$setOnInsert +
                            upsert + returnDocument before/after)
     - findOneAndDelete

   Semantica fiel a la que importa el contrato:
     - filtro evaluado sobre el documento PREVIO (igual que
       el match de Mongo)
     - upsert CON duplicate-key simulable: opcionalmente la
       PRIMERA insercion pierde carrera (inserta el ganador
       con su propio claim y lanza E11000), igual que Mongo
       termina un upsert concurrente cuando otro proceso
       gano con el indice unico.
     - los documentos se llevan por identidad (equivalente
       al indice unico).

   NO conecta a MongoDB real: estas emulaciones sustituyen
   operaciones unitarias; el race multiproceso real sigue
   requiriendo validacion en un Mongo aislado (informe).
========================================================= */

import GameContentDay from "../../src/models/GameContentDay.js";

const IDENTITY_FIELDS = [
  "context",
  "day",
  "gameType",
  "scopeId",
  "entityId",
  "variantKey",
];

function normalize(value) {
  if (value === undefined) return null;
  return value;
}

function toMs(value) {
  if (!value) return null;

  if (value instanceof Date) return value.getTime();

  if (typeof value === "number") return value;

  const parsed = new Date(value).getTime();

  return Number.isFinite(parsed) ? parsed : null;
}

function filterMatches(doc, filter) {
  for (const [field, condition] of Object.entries(filter)) {
    const docValue = normalize(doc?.[field]);

    if (condition && typeof condition === "object" && !(condition instanceof Date)) {
      if ("$ne" in condition || "$lte" in condition) {
        if ("$ne" in condition) {
          const target = normalize(condition.$ne);

          if (docValue === target && !Number.isInteger(docValue)) {
            if (docValue === null || String(docValue) === String(target)) {
              return false;
            }
          }
        }

        if ("$lte" in condition) {
          const limit = toMs(condition.$lte);
          const value = toMs(docValue);

          if (value === null || value > limit) {
            return false;
          }
        }

        continue;
      }

      /* condicion no soportada: no matchea */
      return false;
    }

    if (String(docValue ?? "null") !== String(condition ?? "null")) {
      return false;
    }
  }

  return true;
}

function applyUpdate(doc, update) {
  if (update.$set) {
    for (const [field, value] of Object.entries(update.$set)) {
      doc[field] = value ?? null;
    }
  }

  if (update.$inc) {
    for (const [field, amount] of Object.entries(update.$inc)) {
      doc[field] = (doc[field] ?? 0) + amount;
    }
  }
}

export function installGameContentDayHarness() {
  const docs = new Map(); // identityKey -> doc
  let nextDocId = 1;
  let duplicateUpsertsLeft = 0;

  function identityKeyStable(filter) {
    return IDENTITY_FIELDS.map(
      (field) => filter[field] ?? "null",
    ).join("|");
  }

  function findDoc(filter) {
    for (const doc of docs.values()) {
      if (filterMatches(doc, filter)) {
        return doc;
      }
    }

    return null;
  }

  const originalFindOne = GameContentDay.findOne;
  const originalFindOneAndUpdate = GameContentDay.findOneAndUpdate;
  const originalFindOneAndDelete = GameContentDay.findOneAndDelete;

  GameContentDay.findOne = (filter) => {
    const doc = findDoc(filter);

    return {
      lean: async () => (doc ? { ...doc } : null),
    };
  };

  GameContentDay.findOneAndUpdate = (filter, update, options = {}) => {
    /* Igual que Mongoose: devuelve un objeto CON .lean(). El
       resultado del upsert se calcula sincronicamente. */
    const result = (function resolveResult() {
      const existing = findDoc(filter);

      if (!existing) {
        if (!options.upsert) {
          return null;
        }

        const insertDoc = {
          ...Object.fromEntries(
            IDENTITY_FIELDS.map((field) => [field, filter[field] ?? null]),
          ),
          ...(update?.$setOnInsert || {}),
          _id: `mem-${nextDocId++}`,
        };

        if (duplicateUpsertsLeft > 0) {
          duplicateUpsertsLeft -= 1;

          /* El otro proceso gano la insercion: el documento de
             ese ganador ya existe y ESTE upsert termina con
             duplicate key (E11000), igual que Mongo con indice
             unico entre upserts concurrentes. */
          docs.set(identityKeyStable(filter), {
            ...insertDoc,
            _id: `race-${nextDocId++}`,
            claimOwner: "winner-race",
          });

          const error = new Error(
            "E11000 duplicate key error collection: gamecontentdays",
          );

          error.name = "MongoServerError";
          error.code = 11000;

          throw error;
        }

        docs.set(identityKeyStable(filter), insertDoc);

        /* returnDocument: "before" sobre insert -> null. */
        return null;
      }

      const before = { ...existing };

      applyUpdate(existing, update);

      return options.returnDocument === "after" ? existing : before;
    })();

    return {
      lean: async () => {
        if (result instanceof Error) {
          throw result;
        }

        return result ? { ...result } : null;
      },
    };
  };


  GameContentDay.findOneAndDelete = async (filter) => {
    const doc = findDoc(filter);

    if (!doc) {
      return null;
    }

    docs.delete(identityKeyStable(filter));

    return doc;
  };

  return {
    _docs: docs,
    _identityKey: identityKeyStable,
    _nextDocId: () => nextDocId,

    /* Pre-carga de documentos (snapshots listos, claims...). */
    seed: (identityKey, fields = {}) => {
      const [context, day, gameType, scopeId, entityId, variantKey] =
        identityKey.split("|");
      const doc = {
        _id: `seed-${nextDocId++}`,
        context,
        day: day === "null" ? null : day,
        gameType: gameType === "null" ? null : gameType,
        scopeId: scopeId === "null" ? null : scopeId,
        entityId: entityId === "null" ? null : entityId,
        variantKey: variantKey === "null" ? null : variantKey,
        status: "pending",
        content: null,
        claimOwner: null,
        claimExpiresAt: null,
        attempts: 0,
        lastError: null,
        completedAt: null,
        ...fields,
      };

      docs.set(identityKey, doc);

      return doc;
    },

    markReady: (identityKey, content, owner = null) => {
      const doc = docs.get(identityKey);

      if (doc) {
        doc.status = "ready";
        doc.content = content;
        doc.completedAt = Date.now();
        doc.claimOwner = null;
        doc.claimExpiresAt = null;
      }

      return doc;
    },

    duplicateUpserts: (count = 1) => {
      duplicateUpsertsLeft = count;
    },

    restore: () => {
      GameContentDay.findOne = originalFindOne;
      GameContentDay.findOneAndUpdate = originalFindOneAndUpdate;
      GameContentDay.findOneAndDelete = originalFindOneAndDelete;
      docs.clear();
      duplicateUpsertsLeft = 0;
    },
  };
}
