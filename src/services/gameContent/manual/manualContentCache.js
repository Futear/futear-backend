/* =========================================================
   CACHE EN MEMORIA DE CONTENIDOS MANUALES HIDRATADOS
   =========================================================

   A-O1: evita repetir, por (context, scopeId, day, tipos
   manuales solicitados), el trabajo identico que el
   controller ya hizo antes en el mismo dia:

     - GameContent.find (todas las variantes)
     - agrupacion + selectContentByDay (rotacion diaria)
     - buildHydrationContext (cascada de queries)
     - hydrateGameContent (Promise.all por juego)

   La salida manual es DETERMINISTA: solo depende de
   (a) los documentos GameContent del scope/dia, (b) las
   entidades al momento de hidratar y (c) context +
   scopeEntityId para los stats scoped. Por eso reutilizar
   una entrada del mismo dia/scope es equivalente a
   recalcularla, dentro del TTL.

   SUPUESTO DOCUMENTADO (verificado en el codigo y por
   tests): entityId NO afecta la salida manual — el
   controller solo lo usa en la fase generated. Si un
   hydrator manual llegara a usarlo, esta clave DEBE
   revisarse.

   Patron de referencia: cache de snapshot de bingo/grid
   (TTL en memoria + promesa in-flight), ahora por clave.
   Un solo proceso node index.js: la cache es por proceso;
   en un deploy multi-instancia seria correcta igualmente
   (determinismo) y solo menos efectiva.
========================================================= */

/* =========================================================
   COPIA JSON-SEGURA
   =========================================================

   NO se usa structuredClone: destruye el prototipo de
   instancias de clase (ObjectId pierde toJSON) y cambiaria
   la representacion JSON de la respuesta respecto de la
   peticion original.

   El round-trip JSON es equivalente a la serializacion que
   res.json() hace de todos modos (ObjectId -> hex string
   via toJSON, Date -> ISO string, undefined eliminado):
   JSON.parse(JSON.stringify(x)) produce SIEMPRE el mismo
   JSON que JSON.stringify(x) directo.

   Se clona al GUARDAR (el cache nunca comparte referencias
   con la respuesta del request que lo populo) y otra vez al
   ENTREGAR (mutar la respuesta recibida no corrompe el
   cache).
========================================================= */

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

/* =========================================================
   CONFIGURACION (env, leida en cada uso para tests)
   ========================================================= */

function getTtlMs() {
  const parsed = Number(process.env.MANUAL_CONTENT_CACHE_TTL_MS);

  if (!Number.isFinite(parsed) || parsed < 0) {
    return 5 * 60 * 1000;
  }

  return parsed;
}

function getMaxEntries() {
  const parsed = Number(process.env.MANUAL_CONTENT_CACHE_MAX_ENTRIES);

  if (!Number.isInteger(parsed) || parsed < 1) {
    return 100;
  }

  return parsed;
}

/* =========================================================
   ESTADO
   ========================================================= */

/* key -> { results, variantsSelected, gamesReturned,
            storedAt, expiresAt } */
const cache = new Map();

/* key -> Promise<{ results, variantsSelected,
                   gamesReturned }> en ejecucion */
const inFlight = new Map();

/* =========================================================
   CLAVE
   ========================================================= */

/**
 * Identidad de la fase manual: context + scopeId (ObjectId
 * o null — NUNCA el entityId, que es un campo distinto del
 * frontend y no afecta la salida manual) + day (rotacion
 * diaria por request del cliente) + subset de gameTypes
 * ordenado (independiente del orden del request).
 */
export function buildManualCacheKey({
  context,
  scopeId,
  day,
  manualTypes,
}) {
  const types = [...new Set((manualTypes || []).map((gameType) =>
    String(gameType || "")
      .trim()
      .toLowerCase(),
  ))].sort();

  return [
    String(context || "global"),
    scopeId == null ? "null" : String(scopeId),
    String(day || ""),
    types.join(","),
  ].join("|");
}

/* =========================================================
   LECTURA
   ========================================================= */

/**
 * Entrada vigente o null (TTL vencido -> eliminacion
 * perezosa). Cada entrega es una copia fresca: la respuesta
 * del request NUNCA comparte referencias con el cache.
 */
export function getCachedManualBatch(key) {
  const entry = cache.get(key);

  if (!entry) {
    return null;
  }

  if (Date.now() >= entry.expiresAt) {
    cache.delete(key);

    return null;
  }

  return {
    results: cloneJson(entry.results),
    variantsSelected: entry.variantsSelected,
    gamesReturned: entry.gamesReturned,
    ageMs: Date.now() - entry.storedAt,
  };
}

/**
 * Promesa in-flight de OTRO request con la misma clave, o
 * null. El que espera recibe el MISMO objeto de resultados
 * (debe clonarlo antes de responder).
 *
 * Tambien es la API de introspeccion que usa el test de
 * regresion del orden store -> release.
 */
export function getInFlightManualBatch(key) {
  return inFlight.get(key) || null;
}

/* =========================================================
   ESCRITURA
   ========================================================= */

/**
 * Guarda SOLO resultados completos (el controller decide:
 * todo tipo seleccionado e hidratado). Podas las entradas
 * vencidas y aplica eviccion FIFO acotada antes de
 * insertar. TTL <= 0 desactiva el cache por completo.
 */
export function storeManualBatch(
  key,
  { results, variantsSelected, gamesReturned },
) {
  const ttlMs = getTtlMs();

  if (ttlMs <= 0) {
    return;
  }

  const currentTime = Date.now();

  for (const [existingKey, entry] of cache) {
    if (currentTime >= entry.expiresAt) {
      cache.delete(existingKey);
    }
  }

  const maxEntries = getMaxEntries();

  while (cache.size >= maxEntries) {
    cache.delete(cache.keys().next().value);
  }

  cache.set(key, {
    results: cloneJson(results),
    variantsSelected,
    gamesReturned,
    storedAt: currentTime,
    expiresAt: currentTime + ttlMs,
  });
}

/* =========================================================
   ORQUESTADOR (hit / shared / miss)
   ========================================================= */

/**
 * Resuelve la fase manual de UN request:
 *
 *   - hit:    entrada vigente -> copia fresca por request.
 *   - shared: promesa in-flight de otro request con la
 *             misma clave -> espera REAL (el caller mide
 *             su manualTotalMs incluyendo la espera) y
 *             copia fresca.
 *   - miss:   ejecuta run() (la fase completa del
 *             controller), comparte la promesa, guarda
 *             SOLO resultados completos y entrega copia
 *             fresca.
 *
 * Un rejection de run() se propaga igual que hoy (500 del
 * catch del controller) y limpia el registro in-flight.
 */
export async function resolveManualBatch({ key, run }) {
  const cached = getCachedManualBatch(key);

  if (cached) {
    return { status: "hit", ...cached };
  }

  const pending = inFlight.get(key);

  if (pending) {
    const shared = await pending;

    return {
      status: "shared",
      results: cloneJson(shared.results),
      variantsSelected: shared.variantsSelected,
      gamesReturned: shared.gamesReturned,
      ageMs: null,
    };
  }

  /* Registro explicito: la liberacion en finally corre
     DESPUES del storeManualBatch (el finally se ejecuta
     cuando el valor de retorno ya esta calculado). Asi una
     peticion nueva NUNCA encuentra cache vacio y ninguna
     ejecucion pendiente cuando otra acabo de completar la
     fase con exito: el orden store -> release esta
     garantizado por construccion, no por el orden de
     registro de reacciones de la promesa. */
  const executor = run();

  inFlight.set(key, executor);

  try {
    const fresh = await executor;

    if (fresh.complete) {
      storeManualBatch(key, fresh);
    }

    return {
      status: "miss",
      results: cloneJson(fresh.results),
      variantsSelected: fresh.variantsSelected,
      gamesReturned: fresh.gamesReturned,
      ageMs: null,
    };
  } finally {
    /* Error o exito: la entrada in-flight se libera. En
       error NO hubo store: el siguiente request reintenta
       el flujo completo. */
    if (inFlight.get(key) === executor) {
      inFlight.delete(key);
    }
  }
}

/* =========================================================
   TEST HOOK
   ========================================================= */

/**
 * Limpia el cache entre escenarios de test. No altera
 * ninguna logica del controller; no se usa en produccion.
 */
export function resetManualContentCacheForTests() {
  cache.clear();
  inFlight.clear();
}
