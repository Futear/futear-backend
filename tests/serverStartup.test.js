/**
 * Tests del ARRANQUE del servidor — SIN MongoDB real y sin
 * abrir puertos reales:
 *
 *   1. Orden: connect() termina ANTES de app.listen().
 *   2. Error de conexion: startServer rechaza y app.listen
 *      NUNCA se invoca (nunca "operativo" sin MongoDB).
 *   3. connectDB: errores se propagan (sin process.exit) y
 *      los estados de readyState: 1 = conectado (retorna),
 *      2 = conectando (espera asPromise() y propaga),
 *      3 = disconnecting (rechazo explicito), 0 = conectar.
 *   4. Politica autoIndex/autoCreate: produccion la
 *      desactiva (mongoose.set + opciones de connect); el
 *      resto conserva los defaults; override
 *      MONGOOSE_AUTO_INDEX respetado. (child processes con
 *      dbModeProbe.mjs)
 *   5. Entry point real (node index.js, child process con
 *      startupStubPreload.mjs): un unico connect, connect ->
 *      listen en ese orden, exit 0; y con fallo de conexion:
 *      exit 1 sin listen.
 *
 * El preload parchea mongoose.connect ANTES de importar
 * app.js: si app.js volviera a invocar connectDB() al
 * importarse (bug original), el child contaria dos connects
 * y el test 5 fallaria.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import mongoose from "mongoose";

import app from "../src/app.js";
import { startServer } from "../src/server.js";
import connectDB, {
  isAutoSchemaCreationDisabled,
} from "../src/config/db.js";

const BACKEND_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

const PRELOAD_URL = pathToFileURL(
  path.join(BACKEND_ROOT, "tests", "helpers", "startupStubPreload.mjs"),
).href;

const ENTRYPOINT = path.join(BACKEND_ROOT, "index.js");
const DB_MODE_PROBE = path.join(
  BACKEND_ROOT,
  "tests",
  "helpers",
  "dbModeProbe.mjs",
);

/* Puerto descartado: NUNCA una base real. */
const SAFE_URI = "mongodb://127.0.0.1:9/probe-sin-mongodb";

function runNode(args, extraEnv = {}) {
  const env = { ...process.env, ...extraEnv };

  env.MONGODB_URI = SAFE_URI;

  for (const key of [
    "NODE_ENV",
    "MONGOOSE_AUTO_INDEX",
    "PREWARM_ENABLED",
    "PROBE_CONNECT_FAIL",
  ]) {
    if (!(key in extraEnv)) delete env[key];
  }

  return spawnSync(process.execPath, args, {
    cwd: BACKEND_ROOT,
    env,
    encoding: "utf8",
    timeout: 20000,
  });
}

function occurrences(text, needle) {
  return text.split(needle).length - 1;
}

function parseProbeJson(result) {
  assert.equal(
    result.status,
    0,
    `probe fallo (status=${result.status}, signal=${result.signal}): ${result.stderr}`,
  );

  const lines = result.stdout.trim().split(/\r?\n/);

  return JSON.parse(lines[lines.length - 1]);
}

/* =========================================================
   1. ORDEN DE ARRANQUE (inyeccion doble)
   ========================================================= */

test("orden de arranque: connect() termina antes de app.listen()", async () => {
  const order = [];
  const originalListen = app.listen;
  const originalPrewarm = process.env.PREWARM_ENABLED;

  /* Garantiza que el scheduler pre-warm no arranque aqui. */
  process.env.PREWARM_ENABLED = "false";

  app.listen = (port, callback) => {
    order.push("listen");

    setImmediate(callback);

    return {
      once() {},
      removeListener() {},
      close(done) {
        if (done) done();
      },
    };
  };

  try {
    const server = await startServer({
      port: 0,
      connect: async () => {
        await new Promise((resolve) => setTimeout(resolve, 15));
        order.push("connected");
      },
      log: () => {},
    });

    assert.ok(server, "startServer debe resolver con el server");
    assert.deepEqual(order, ["connected", "listen"]);
  } finally {
    app.listen = originalListen;

    if (originalPrewarm === undefined) {
      delete process.env.PREWARM_ENABLED;
    } else {
      process.env.PREWARM_ENABLED = originalPrewarm;
    }
  }
});

/* =========================================================
   2. ERROR DE CONEXION -> SIN HTTP
   ========================================================= */

test("error de conexion: startServer rechaza y app.listen nunca se invoca", async () => {
  const originalListen = app.listen;
  let listenCalled = false;

  app.listen = () => {
    listenCalled = true;
    return { once() {}, removeListener() {} };
  };

  try {
    await assert.rejects(
      () =>
        startServer({
          port: 0,
          connect: async () => {
            throw new Error("fallo simulado de MongoDB");
          },
          log: () => {},
        }),
      /fallo simulado de MongoDB/,
    );

    assert.equal(
      listenCalled,
      false,
      "no debe abrirse HTTP si la conexion fallo",
    );
  } finally {
    app.listen = originalListen;
  }
});

/* =========================================================
   3. connectDB: ERRORES Y ESTADO
   ========================================================= */

test("connectDB: el error de conexion se propaga (sin process.exit)", async () => {
  const originalConnect = mongoose.connect;

  mongoose.connect = async () => {
    throw new Error("URI invalida simulada");
  };

  try {
    /* Si connectDB llamara process.exit(1), este proceso de
       test moriria y la suite entera fallaria. */
    await assert.rejects(() => connectDB(), /URI invalida simulada/);
  } finally {
    mongoose.connect = originalConnect;
  }
});

test("connectDB: no abre una segunda conexion si ya hay una activa", async () => {
  const originalConnect = mongoose.connect;
  let connectCalls = 0;

  mongoose.connect = async () => {
    connectCalls += 1;
    return mongoose;
  };

  Object.defineProperty(mongoose.connection, "readyState", {
    configurable: true,
    value: 1,
  });

  try {
    await connectDB();

    assert.equal(connectCalls, 0, "no debe reconectar con readyState >= 1");
  } finally {
    delete mongoose.connection.readyState;
    mongoose.connect = originalConnect;
  }
});

/* =========================================================
   3b. ESTADOS DE CONEXION (readyState 2 y 3)
   ========================================================= */

test("connectDB: estado 2 (conectando) espera a asPromise() y no dispara connect", async () => {
  const originalConnect = mongoose.connect;
  const originalAsPromise = mongoose.connection.asPromise;
  const order = [];

  let releaseGate;
  const gate = new Promise((resolve) => {
    releaseGate = resolve;
  });

  let connectCalls = 0;

  mongoose.connect = async () => {
    connectCalls += 1;
    return mongoose;
  };

  mongoose.connection.asPromise = async () => {
    await gate;
    order.push("asPromise");
  };

  Object.defineProperty(mongoose.connection, "readyState", {
    configurable: true,
    value: 2,
  });

  /* connectDB (estado 2) escribe "conectado" desde un
     contexto asincrono. En Windows, Node 20.12 + node --test
     corrompe el mensaje de protocolo del runner si ese write
     se superpone con otro (se reprodujo 5/5 con el log
     asincrono del test 1): se captura el log para no tocar
     el comportamiento bajo prueba. */
  const rawLog = console.log;
  console.log = () => {};
  try {
    const pending = connectDB().then(() => {
      order.push("connectDB");
    });

    await new Promise((resolve) => setImmediate(resolve));

    assert.deepEqual(
      order,
      [],
      "no debe resolver antes de que asPromise resuelva",
    );
    assert.equal(connectCalls, 0, "no debe lanzar un connect paralelo");

    releaseGate();
    await pending;

    assert.deepEqual(order, ["asPromise", "connectDB"]);
    assert.equal(connectCalls, 0);
  } finally {
    console.log = rawLog;
    delete mongoose.connection.readyState;
    mongoose.connect = originalConnect;
    mongoose.connection.asPromise = originalAsPromise;
  }
});

test("connectDB: estado 2 (conectando) propaga el error de la conexion en curso", async () => {
  const originalConnect = mongoose.connect;
  const originalAsPromise = mongoose.connection.asPromise;

  mongoose.connect = async () => {
    throw new Error("no debe llamarse mongoose.connect");
  };

  mongoose.connection.asPromise = () =>
    Promise.reject(new Error("fallo de la conexion en curso"));

  Object.defineProperty(mongoose.connection, "readyState", {
    configurable: true,
    value: 2,
  });

  try {
    await assert.rejects(() => connectDB(), /fallo de la conexion en curso/);
  } finally {
    delete mongoose.connection.readyState;
    mongoose.connect = originalConnect;
    mongoose.connection.asPromise = originalAsPromise;
  }
});

test("connectDB: estado 3 (disconnecting) rechaza el arranque explicitamente", async () => {
  const originalConnect = mongoose.connect;
  let connectCalls = 0;

  mongoose.connect = async () => {
    connectCalls += 1;
    return mongoose;
  };

  Object.defineProperty(mongoose.connection, "readyState", {
    configurable: true,
    value: 3,
  });

  try {
    await assert.rejects(() => connectDB(), /disconnecting/);
    assert.equal(connectCalls, 0, "no debe intentar conectar en estado 3");
  } finally {
    delete mongoose.connection.readyState;
    mongoose.connect = originalConnect;
  }
});

/* =========================================================
   4. POLITICA AUTOINDEX / AUTOCREATE
   ========================================================= */

test("isAutoSchemaCreationDisabled: produccion desactiva; el resto conserva defaults", () => {
  assert.equal(isAutoSchemaCreationDisabled({ NODE_ENV: "production" }), true);
  assert.equal(isAutoSchemaCreationDisabled({ NODE_ENV: "development" }), false);
  assert.equal(isAutoSchemaCreationDisabled({}), false);

  /* Override explicito en AMBAS direcciones. */
  assert.equal(
    isAutoSchemaCreationDisabled({
      NODE_ENV: "production",
      MONGOOSE_AUTO_INDEX: "true",
    }),
    false,
  );
  assert.equal(
    isAutoSchemaCreationDisabled({
      MONGOOSE_AUTO_INDEX: "false",
    }),
    true,
  );

  /* Valor desconocido: se ignora y manda NODE_ENV (seguro). */
  assert.equal(
    isAutoSchemaCreationDisabled({
      NODE_ENV: "production",
      MONGOOSE_AUTO_INDEX: "cualquiera",
    }),
    true,
  );
});

/* =========================================================
   5. ENTRY POINT REAL (child process, con stubs)
   ========================================================= */

test("entrypoint (node index.js): un unico connect, connect -> listen, exit 0", () => {
  const result = runNode(["--import", PRELOAD_URL, ENTRYPOINT], {
    NODE_ENV: "production",
    PORT: "0",
    PREWARM_ENABLED: "false",
  });

  assert.equal(
    result.status,
    0,
    `status=${result.status} signal=${result.signal}\n` +
      `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`,
  );

  assert.equal(
    occurrences(result.stdout, "[probe] connect"),
    1,
    "exactamente una conexion (app.js NO debe invocar connectDB al importarse)",
  );

  const connectIdx = result.stdout.indexOf("[probe] connect");
  const listenIdx = result.stdout.indexOf("[probe] listen");

  assert.ok(connectIdx >= 0, "falta el marcador de connect");
  assert.ok(listenIdx >= 0, "falta el marcador de listen");
  assert.ok(
    connectIdx < listenIdx,
    "connect debe preceder a listen",
  );

  /* dotenv.config({override:true}) puede pisar PORT con el
     valor de .env, por eso solo se exige un puerto numerico. */
  assert.match(result.stdout, /Servidor corriendo en puerto \d+/);
});

test("entrypoint (node index.js): fallo de conexion -> exit 1 y sin listen", () => {
  const result = runNode(["--import", PRELOAD_URL, ENTRYPOINT], {
    NODE_ENV: "production",
    PORT: "0",
    PREWARM_ENABLED: "false",
    PROBE_CONNECT_FAIL: "1",
  });

  assert.equal(
    result.status,
    1,
    `debe salir con codigo 1 (status=${result.status})\n` +
      `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`,
  );

  assert.ok(
    result.stdout.includes("[probe] connect"),
    "el intento de conexion debe producirse",
  );

  assert.ok(
    !result.stdout.includes("[probe] listen"),
    "no debe abrirse HTTP con la conexion fallida",
  );

  assert.match(result.stderr, /No se pudo iniciar el servidor/);
});

/* =========================================================
   6. MODO DE MONGOOSE POR ENTORNO (child processes)
   ========================================================= */

test("produccion: mongoose.set y connect() con autoIndex/autoCreate en false", () => {
  const parsed = parseProbeJson(
    runNode([DB_MODE_PROBE], { NODE_ENV: "production" }),
  );

  assert.equal(parsed.disabled, true);
  assert.equal(parsed.moduleAutoIndex, false);
  assert.equal(parsed.moduleAutoCreate, false);
  assert.equal(parsed.connectOptions.autoIndex, false);
  assert.equal(parsed.connectOptions.autoCreate, false);
  assert.equal(parsed.connectOptions.maxPoolSize, 10);
});

test("sin NODE_ENV: conserva los defaults de Mongoose (desarrollo/pruebas)", () => {
  const parsed = parseProbeJson(runNode([DB_MODE_PROBE], {}));

  assert.equal(parsed.disabled, false);
  assert.equal(parsed.moduleAutoIndex, true);
  assert.equal(parsed.moduleAutoCreate, true);

  /* Sin politica desactivada: autoIndex/autoCreate NO se
     pasan a mongoose.connect(); se conservan los defaults. */
  assert.ok(!("autoIndex" in parsed.connectOptions));
  assert.ok(!("autoCreate" in parsed.connectOptions));
  assert.equal(parsed.connectOptions.maxPoolSize, 10);
});

test("override MONGOOSE_AUTO_INDEX=true reactiva autoIndex en produccion", () => {
  const parsed = parseProbeJson(
    runNode([DB_MODE_PROBE], {
      NODE_ENV: "production",
      MONGOOSE_AUTO_INDEX: "true",
    }),
  );

  assert.equal(parsed.disabled, false);
  assert.equal(parsed.moduleAutoIndex, true);
  assert.equal(parsed.moduleAutoCreate, true);

  /* Sin politica desactivada: autoIndex/autoCreate NO se
     pasan a mongoose.connect(); se conservan los defaults. */
  assert.ok(!("autoIndex" in parsed.connectOptions));
  assert.ok(!("autoCreate" in parsed.connectOptions));
  assert.equal(parsed.connectOptions.maxPoolSize, 10);
});
