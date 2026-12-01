/**
 * Token interno del batch de contenido (X-Futear-Internal):
 *
 *   1. 401 sin header o con token incorrecto, sin ejecutar
 *      el controlador (next no se llama).
 *   2. Paso con token correcto.
 *   3. Fail closed: secreto ausente/vacio en enforce -> 503.
 *   4. Modo "off" explicito y validacion del modo default.
 *   5. Comparacion en tiempo constante con guarda de
 *      longitud (sin excepciones).
 *   6. Sin filtracion del secreto en logs.
 *   7. Integracion con Express: el rechazo ocurre antes del
 *      handler downstream (equivalente al controlador).
 *
 * Sin MongoDB, sin red, sin generacion de contenido.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import express from "express";

import {
  createContentInternalTokenGuard,
  safeTokenEquals,
} from "../src/middleware/internalToken.js";

const TOKEN = "token-solo-para-tests-0123456789abcdef";

/* =========================================
   HELPERS UNITARIOS (mismo estilo que
   emergencyRateLimit.test.js)
========================================= */

function mockReq({ headers = {} } = {}) {
  return { method: "GET", headers };
}

function mockRes() {
  const res = {
    statusCode: 0,
    headers: {},
    body: undefined,
    set(name, value) {
      res.headers[name] = value;
    },
    status(code) {
      res.statusCode = code;
      return res;
    },
    json(payload) {
      res.body = payload;
      return res;
    },
  };

  return res;
}

async function run(guard, req) {
  const res = mockRes();
  let nextCalled = false;

  await guard(req, res, () => {
    nextCalled = true;
  });

  return { res, nextCalled };
}

/* Env temporal aislado por test (restaurado siempre). */
async function withTokenEnv(values, fn) {
  const saved = {
    CONTENT_INTERNAL_TOKEN: process.env.CONTENT_INTERNAL_TOKEN,
    CONTENT_INTERNAL_TOKEN_MODE: process.env.CONTENT_INTERNAL_TOKEN_MODE,
  };

  delete process.env.CONTENT_INTERNAL_TOKEN;
  delete process.env.CONTENT_INTERNAL_TOKEN_MODE;

  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }

  try {
    return await fn();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
}

/* =========================================
   1. AUTENTICACION (401)
========================================= */

test("sin header: 401 y el controlador NO se ejecuta", async () => {
  const guard = createContentInternalTokenGuard({ token: TOKEN });

  const { res, nextCalled } = await run(guard, mockReq());

  assert.equal(res.statusCode, 401);
  assert.deepEqual(res.body, { error: "Unauthorized" });
  assert.equal(nextCalled, false);
  assert.equal(res.headers["Cache-Control"], "no-store");
});

test("token incorrecto (misma longitud): 401", async () => {
  const guard = createContentInternalTokenGuard({ token: TOKEN });

  const wrong = TOKEN.slice(0, -1) + "X";

  const { res, nextCalled } = await run(
    guard,
    mockReq({ headers: { "x-futear-internal": wrong } }),
  );

  assert.equal(res.statusCode, 401);
  assert.equal(nextCalled, false);
});

test("token incorrecto (distinta longitud): 401 sin excepcion", async () => {
  const guard = createContentInternalTokenGuard({ token: TOKEN });

  const { res, nextCalled } = await run(
    guard,
    mockReq({ headers: { "x-futear-internal": "corto" } }),
  );

  assert.equal(res.statusCode, 401);
  assert.equal(nextCalled, false);
});

test("token correcto: pasa (next) sin respuesta propia", async () => {
  const guard = createContentInternalTokenGuard({ token: TOKEN });

  const { res, nextCalled } = await run(
    guard,
    mockReq({ headers: { "x-futear-internal": TOKEN } }),
  );

  assert.equal(nextCalled, true);
  assert.equal(res.statusCode, 0);
  assert.equal(res.body, undefined);
});

test("no se distingue token ausente de token incorrecto (mismo 401)", async () => {
  const guard = createContentInternalTokenGuard({ token: TOKEN });

  const missing = await run(guard, mockReq());
  const wrong = await run(
    guard,
    mockReq({ headers: { "x-futear-internal": "otro-token-distinto" } }),
  );

  assert.deepEqual(missing.res.body, wrong.res.body);
  assert.equal(missing.res.statusCode, wrong.res.statusCode);
});

/* =========================================
   2. FAIL CLOSED (503): secreto ausente/vacio
========================================= */

test("enforce sin CONTENT_INTERNAL_TOKEN en el entorno: 503 sin ejecutar el controlador", async () => {
  await withTokenEnv({ CONTENT_INTERNAL_TOKEN: undefined }, async () => {
    const guard = createContentInternalTokenGuard();

    /* Incluso CON header presente: sin secreto no se valida. */
    const { res, nextCalled } = await run(
      guard,
      mockReq({ headers: { "x-futear-internal": TOKEN } }),
    );

    assert.equal(res.statusCode, 503);
    assert.deepEqual(res.body, {
      error: "internal_auth_not_configured",
    });
    assert.equal(nextCalled, false);
    assert.equal(res.headers["Cache-Control"], "no-store");
  });
});

test("enforce con secreto vacio o solo espacios: 503", async () => {
  for (const secret of ["", "   "]) {
    await withTokenEnv(
      { CONTENT_INTERNAL_TOKEN: secret },
      async () => {
        const guard = createContentInternalTokenGuard();

        const { res, nextCalled } = await run(
          guard,
          mockReq({ headers: { "x-futear-internal": secret } }),
        );

        assert.equal(res.statusCode, 503, JSON.stringify(secret));
        assert.equal(nextCalled, false);
      },
    );
  }
});

test("el aviso de secreto ausente se emite una sola vez", async () => {
  await withTokenEnv({ CONTENT_INTERNAL_TOKEN: undefined }, async () => {
    const messages = [];
    const guard = createContentInternalTokenGuard({
      log: (message) => messages.push(message),
    });

    await run(guard, mockReq());
    await run(guard, mockReq());
    await run(guard, mockReq());

    assert.equal(messages.length, 1);
    assert.match(messages[0], /CONTENT_INTERNAL_TOKEN/);
  });
});

/* =========================================
   3. MODO (default enforce / off de emergencia)
========================================= */

test("modo default: enforce (sin env y con valor invalido)", async () => {
  for (const mode of [undefined, "ENFORCE", "enforce ", "otro", "0"]) {
    await withTokenEnv(
      {
        CONTENT_INTERNAL_TOKEN: TOKEN,
        CONTENT_INTERNAL_TOKEN_MODE: mode,
      },
      async () => {
        const guard = createContentInternalTokenGuard();

        const { res, nextCalled } = await run(guard, mockReq());

        assert.equal(res.statusCode, 401, JSON.stringify(mode));
        assert.equal(nextCalled, false);
      },
    );
  }
});

test("modo off explicito (env): pasa sin verificar", async () => {
  await withTokenEnv(
    {
      CONTENT_INTERNAL_TOKEN: TOKEN,
      CONTENT_INTERNAL_TOKEN_MODE: "off",
    },
    async () => {
      const guard = createContentInternalTokenGuard();

      const { nextCalled } = await run(guard, mockReq());

      assert.equal(nextCalled, true);
    },
  );
});

test("modo off explicito (factory) prevalece sobre la env", async () => {
  await withTokenEnv(
    {
      CONTENT_INTERNAL_TOKEN: TOKEN,
      CONTENT_INTERNAL_TOKEN_MODE: "enforce",
    },
    async () => {
      const guard = createContentInternalTokenGuard({ mode: "off" });

      const { nextCalled } = await run(guard, mockReq());

      assert.equal(nextCalled, true);
    },
  );
});

test("off sigue sin servir contenido: solo delega (no escribe respuesta)", async () => {
  const guard = createContentInternalTokenGuard({
    mode: "off",
    token: TOKEN,
  });

  const { res, nextCalled } = await run(guard, mockReq());

  assert.equal(nextCalled, true);
  assert.equal(res.statusCode, 0);
  assert.deepEqual(res.headers, {});
});

/* =========================================
   4. COMPARACION (timingSafeEqual + longitud)
========================================= */

test("safeTokenEquals: iguales -> true; distintos -> false", () => {
  assert.equal(safeTokenEquals(TOKEN, TOKEN), true);
  assert.equal(safeTokenEquals(TOKEN, TOKEN + "x"), false);
  assert.equal(safeTokenEquals(TOKEN, TOKEN.slice(0, -1) + "Y"), false);
});

test("safeTokenEquals: longitudes distintas no lanzan (guarda previa)", () => {
  assert.equal(safeTokenEquals("a", TOKEN), false);
  assert.equal(safeTokenEquals(TOKEN + TOKEN, TOKEN), false);
});

test("safeTokenEquals: vacios y no-strings -> false", () => {
  assert.equal(safeTokenEquals("", TOKEN), false);
  assert.equal(safeTokenEquals(TOKEN, ""), false);
  assert.equal(safeTokenEquals(undefined, TOKEN), false);
  assert.equal(safeTokenEquals(null, TOKEN), false);
  assert.equal(safeTokenEquals(["a"], "a"), false);
});

test("safeTokenEquals: unicode de igual longitud en bytes se compara correctamente", () => {
  const secret = "token-con-acentos-áéíóú-0123456789";

  assert.equal(safeTokenEquals(secret, secret), true);
  assert.equal(safeTokenEquals(secret, secret.replace("á", "a")), false);
});

/* =========================================
   5. SIN FILTRACION DEL SECRETO
========================================= */

test("el secreto nunca aparece en logs ni en respuestas", async () => {
  const captured = [];
  const original = {
    log: console.log,
    warn: console.warn,
    error: console.error,
  };

  const capture = (...args) => captured.push(args);

  console.log = capture;
  console.warn = capture;
  console.error = capture;

  try {
    /* 401: header incorrecto. */
    await run(
      createContentInternalTokenGuard({ token: TOKEN }),
      mockReq({ headers: { "x-futear-internal": "valor-incorrecto" } }),
    );

    /* 503: secreto ausente (con log del middleware). */
    await withTokenEnv({ CONTENT_INTERNAL_TOKEN: undefined }, async () => {
      await run(createContentInternalTokenGuard(), mockReq());
    });

    /* Peticion valida: tampoco debe loguear el token. */
    await run(
      createContentInternalTokenGuard({ token: TOKEN }),
      mockReq({ headers: { "x-futear-internal": TOKEN } }),
    );
  } finally {
    console.log = original.log;
    console.warn = original.warn;
    console.error = original.error;
  }

  const joined = JSON.stringify(captured);

  assert.equal(joined.includes(TOKEN), false, "el token no se loguea");
  assert.equal(joined.includes("valor-incorrecto"), false);
});

test("las respuestas 401 y 503 no reflejan el token recibido", async () => {
  const guard = createContentInternalTokenGuard({ token: TOKEN });

  const wrong = await run(
    guard,
    mockReq({ headers: { "x-futear-internal": "token-recibido-secreto" } }),
  );

  assert.equal(
    JSON.stringify(wrong.res.body).includes("token-recibido-secreto"),
    false,
  );
});

/* =========================================
   6. INTEGRACION EXPRESS (rechazo ANTES
      del handler downstream / controlador)
========================================= */

test("Express: 401 sin header y el handler downstream no corre; 200 con token", async () => {
  const app = express();

  let downstreamCalls = 0;

  app.get(
    "/api/game-contents/batch",
    createContentInternalTokenGuard({ token: TOKEN }),
    (req, res) => {
      downstreamCalls += 1;
      res.json({ ok: true });
    },
  );

  const server = app.listen(0);

  await new Promise((resolve) => server.once("listening", resolve));

  const { port } = server.address();
  const url = `http://127.0.0.1:${port}/api/game-contents/batch`;

  try {
    const unauthorized = await fetch(url);

    assert.equal(unauthorized.status, 401);
    assert.deepEqual(await unauthorized.json(), { error: "Unauthorized" });
    assert.equal(unauthorized.headers.get("cache-control"), "no-store");
    assert.equal(downstreamCalls, 0, "el controlador no debe ejecutarse");

    const authorized = await fetch(url, {
      headers: { "X-Futear-Internal": TOKEN },
    });

    assert.equal(authorized.status, 200);
    assert.deepEqual(await authorized.json(), { ok: true });
    assert.equal(downstreamCalls, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("Express: en enforce sin secreto, 503 aunque el header venga con valor", async () => {
  await withTokenEnv({ CONTENT_INTERNAL_TOKEN: undefined }, async () => {
    const app = express();
    let downstreamCalls = 0;

    app.get(
      "/api/game-contents/batch",
      createContentInternalTokenGuard(),
      (req, res) => {
        downstreamCalls += 1;
        res.json({ ok: true });
      },
    );

    const server = app.listen(0);

    await new Promise((resolve) => server.once("listening", resolve));

    const { port } = server.address();

    try {
      const response = await fetch(
        `http://127.0.0.1:${port}/api/game-contents/batch`,
        { headers: { "X-Futear-Internal": TOKEN } },
      );

      assert.equal(response.status, 503);
      assert.equal(downstreamCalls, 0);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

/* =========================================
   7. CABLEADO REAL (pins de fuente)
========================================= */

test("la ruta del batch monta el guard ANTES del controlador", () => {
  const source = fs.readFileSync(
    path.join(process.cwd(), "src/routes/gameContentRoutes.js"),
    "utf8",
  );

  const guardIndex = source.indexOf("createContentInternalTokenGuard()");
  const controllerIndex = source.indexOf("resolveBatchGameContent,");

  assert.ok(guardIndex > 0);
  assert.ok(controllerIndex > guardIndex, "guard antes que controlador");

  /* Las demas rutas de la API no se tocan en este archivo. */
  assert.equal(
    (source.match(/router\.get\(/g) || []).length,
    1,
  );
});
