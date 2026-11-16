/* =========================================================
   RATE LIMIT DE EMERGENCIA — CAPA 2 (en memoria, sin deps)

   Proteccion COMPLEMENTARIA para solicitudes directas a
   Railway que eviten Cloudflare. La capa 1 (bindings de
   Rate Limiting en los 3 Workers) ya protege el borde;
   esta capa defiende el origen.

   MODOS (env RATE_LIMIT_MODE, default "off"):
     - off:     desactivado. Retorno inmediato, sin estado.
     - observe: cuenta y registra eventos AGREGADOS (sin IPs
                ni query) pero nunca bloquea.
     - enforce: devuelve HTTP 429 al superar el limite.

   GRUPOS PROTEGIDOS (solo GET; OPTIONS y otros metodos no
   consumen):
     - content:  GET /api/game-contents/batch   (120/min)
     - datasets: GET /api/datasets/*            (120/min)
     - search:   GET /api/players/search y
                 GET /api/coaches/search        (300/min
                 compartidos entre players y coaches)

   LIMITES PROVISIONALES DE EMERGENCIA. No son limites
   definitivos: se revisan con metricas reales. Overridables
   por env (RATE_LIMIT_CONTENT_PER_MIN,
   RATE_LIMIT_DATASETS_PER_MIN, RATE_LIMIT_SEARCH_PER_MIN)
   para operar sin redeploy; default a los valores de arriba.

   CLAVE: req.ip, segun la config real y comprobada de
   Express/Railway (trust proxy 1 en app.js). El proxy de
   Railway es el unico salto confiable y agrega la IP real a
   X-Forwarded-For, asi que un cliente NO puede falsificar
   req.ip con headers (CF-Connecting-IP, X-Forwarded-For,
   X-Real-IP propios NO son leidos por este middleware).

   RIESGO DOCUMENTADO (no activar enforce sin resolverlo):
   las solicitudes legitimas que llegan via los Workers de
   Cloudflare comparten la IP de salida de Cloudflare, asi
   que TODAS cuentan contra el mismo req.ip. Los limites de
   esta capa son altos justamente por eso: solo frenan
   volumenes brutales de origen directo.

   FAIL-OPEN deliberado:
     - Sin req.ip: no se limita ni se comparte una clave
       vacia (no hay identidad confiable).
     - Memoria en el cap duro: las claves nuevas dejan de
       trackearse (no se bloquean) para que un ataque con
       millones de IPs no crezca la RAM sin limite.
========================================================= */

const WINDOW_MS = 60 * 1000;

const DEFAULT_LIMITS = {
  content: 120,
  datasets: 120,
  search: 300,
};

const MAX_ENTRIES = 10000;

const VALID_MODES = ["off", "observe", "enforce"];

/* Direcciones loopback (v4, v6 y mapeada dual-stack). */
const LOOPBACK_ADDRESSES = new Set([
  "127.0.0.1",
  "::1",
  "::ffff:127.0.0.1",
]);

/* Grupos protegidos: match por metodo GET y ruta exacta o
   prefijo. Sin query, sin headers del cliente en el match. */
const GROUPS = [
  {
    name: "content",
    envLimit: "RATE_LIMIT_CONTENT_PER_MIN",
    match: (req) => req.path === "/api/game-contents/batch",
  },
  {
    name: "datasets",
    envLimit: "RATE_LIMIT_DATASETS_PER_MIN",
    match: (req) => req.path.startsWith("/api/datasets/"),
  },
  {
    name: "search",
    envLimit: "RATE_LIMIT_SEARCH_PER_MIN",
    match: (req) =>
      req.path === "/api/players/search" ||
      req.path === "/api/coaches/search",
  },
];

function normalizeMode(mode) {
  return VALID_MODES.includes(mode) ? mode : "off";
}

function readLimitsFromEnv() {
  const read = (envName, fallback) => {
    const value = Number(process.env[envName]);

    return Number.isInteger(value) && value > 0 ? value : fallback;
  };

  return {
    content: read("RATE_LIMIT_CONTENT_PER_MIN", DEFAULT_LIMITS.content),
    datasets: read("RATE_LIMIT_DATASETS_PER_MIN", DEFAULT_LIMITS.datasets),
    search: read("RATE_LIMIT_SEARCH_PER_MIN", DEFAULT_LIMITS.search),
  };
}

/* =========================================================
   FABRICA DEL MIDDLEWARE
========================================================= */

export function createEmergencyRateLimiter({
  mode,
  limits,
  windowMs = WINDOW_MS,
  now = () => Date.now(),
  maxEntries = MAX_ENTRIES,
  log = console.log,
} = {}) {
  const activeMode = normalizeMode(mode ?? process.env.RATE_LIMIT_MODE);

  const resolvedLimits = limits ?? readLimitsFromEnv();

  /* Clave: "<grupo>:<ip>" -> { start, count } (ventana fija). */
  const buckets = new Map();

  let exceededEvents = 0;

  /* =====================================
     EXENCION INTERNA (pre-warm)
     Doble condicion: NINGUNA de las dos por separado es
     garantia de peticion interna.
       1) req.ip loopback: hoy es seguro porque con
          trust proxy 1 el proxy de Railway agrega la IP
          real del cliente a X-Forwarded-For y es el unico
          salto confiable -> un header X-Forwarded-For
          falsificado por el cliente NO define req.ip.
          Pero si la cadena de proxies cambiara, quedaria
          expuesto: NO se confia solo en esto.
       2) req.socket.remoteAddress loopback: el par TCP
          real. Una solicitud publica aterriza al backend
          con la direccion interna del proxy de Railway,
          nunca loopback. El pre-warm conecta DIRECTO por
          127.0.0.1, sin proxy.
     La exencion exige AMBAS: falsificar req.ip no engana
     al socket, y ninguna solicitud publica tiene socket
     loopback en Railway.
    ===================================== */

  function isInternalRequest(req) {
    return (
      LOOPBACK_ADDRESSES.has(req.ip) &&
      LOOPBACK_ADDRESSES.has(req.socket?.remoteAddress)
    );
  }

  /* Limpieza: elimina buckets de ventanas ya vencidas. */
  function prune(time) {
    for (const [key, bucket] of buckets) {
      if (time - bucket.start >= windowMs) {
        buckets.delete(key);
      }
    }
  }

  function middleware(req, res, next) {
    /* Fast path: modo off -> cero costo, cero estado. */
    if (activeMode === "off") {
      return next();
    }

    /* Solo GET; OPTIONS, POST, etc. no consumen. */
    if (req.method !== "GET") {
      return next();
    }

    const group = GROUPS.find((candidate) => candidate.match(req));

    /* Rutas no protegidas: pasan sin contar. */
    if (!group) {
      return next();
    }

    /* Sin identidad confiable: fail-open, sin clave vacia
       compartida (evita bloqueo colectivo). */
    if (!req.ip) {
      return next();
    }

    /* Pre-warm y trafico interno real: exentos. */
    if (isInternalRequest(req)) {
      return next();
    }

    const key = `${group.name}:${req.ip}`;
    const time = now();

    let bucket = buckets.get(key);

    if (!bucket || time - bucket.start >= windowMs) {
      if (!bucket && buckets.size >= maxEntries) {
        /* Cap duro anti-RAM: primero barremos vencidos... */
        prune(time);
      }

      if (!bucket && buckets.size >= maxEntries) {
        /* ...y aun asi esta lleno: fail-open para claves
           NUEVAS. Las claves existentes siguen trackeadas
           y bloqueables. Un ataque con millones de IPs
           unicas no puede hacer crecer la memoria. */
        return next();
      }

      bucket = { start: time, count: 0 };

      buckets.set(key, bucket);
    }

    bucket.count += 1;

    if (bucket.count > resolvedLimits[group.name]) {
      exceededEvents += 1;

      if (activeMode === "observe") {
        /* Evento agregado: SIN IP, SIN query, SIN headers. */
        log(`[RATE-LIMIT observe] exceso en grupo=${group.name} (ventana 60s)`);

        return next();
      }

      /* enforce: 429 con JSON de error (contrato igual que el
         resto del backend), Retry-After real de la ventana y
         no-store para que ningun cache la almacene. */
      const retryAfter = Math.max(
        1,
        Math.ceil((bucket.start + windowMs - time) / 1000),
      );

      res.set("Retry-After", String(retryAfter));

      res.set("Cache-Control", "no-store");

      return res.status(429).json({
        error: "rate_limited",
        message: "Demasiadas solicitudes",
      });
    }

    return next();
  }

  /* Diagnostico para tests y operacion (sin IPs). */
  middleware.stats = () => ({
    mode: activeMode,
    limits: resolvedLimits,
    windowMs,
    entries: buckets.size,
    exceededEvents,
  });

  middleware.reset = () => {
    buckets.clear();
    exceededEvents = 0;
  };

  return middleware;
}
