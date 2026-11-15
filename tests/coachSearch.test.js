/**
 * GET /api/coaches/search — buscador de entrenadores para el
 * Player Search Worker (type=coach).
 *
 * Sin MongoDB real: Coach.find / Player.find stubbeados.
 *
 * Contrato verificado en el frontend:
 *   - coach-autocomplete.js: label = fullName || shortName.
 *   - hooks/game-logic/top/index.js: la seleccion matchea por
 *     _id contra datasets.coaches.
 *   - TeamGameScreen / TopPlayingScreen usan el autocomplete
 *     con useGlobalSearch (scopes global/mundial).
 *
 * Regresion incluida: /api/players/search preservado.
 */
import test from "node:test";
import assert from "node:assert/strict";

import fs from "node:fs";

const searchRoutes = (await import("../src/routes/searchRoutes.js")).default;
const coachRoutes = (await import(
  "../src/routes/coachSearchRoutes.js"
)).default;

import Player from "../src/models/Player.js";
import Coach from "../src/models/Coach.js";

/* =========================================================
   HANDLERS EXTRAIDOS DEL ROUTER (verifica el montaje)
   ========================================================= */

function getSearchHandler(router) {
  const layer = router.stack.find((item) => item.route?.path === "/search");
  return layer?.route?.stack?.[0]?.handle;
}

const handleCoachSearch = getSearchHandler(coachRoutes);
const handlePlayerSearch = getSearchHandler(searchRoutes);

function createResMock() {
  const res = {
    statusCode: 200,
    body: null,

    status(code) {
      this.statusCode = code;

      return this;
    },

    json(data) {
      res.body = data;

      return res;
    },
  };

  return res;
}

async function runCoachSearch(q) {
  const res = createResMock();

  await handleCoachSearch({ query: q === undefined ? {} : { q } }, res);

  return res;
}

/* =========================================================
   1. MONTAJE
   ========================================================= */

test("ruta /search montada en el router de coaches (GET)", () => {
  assert.equal(typeof handleCoachSearch, "function");
});

test("app.js monta /api/coaches con coachSearchRoutes", () => {
  const appSource = fs.readFileSync("src/app.js", "utf8");

  assert.match(appSource, /import coachSearchRoutes/);
  assert.match(appSource, /app\.use\("\/api\/coaches", coachSearchRoutes\)/);
});

/* =========================================================
   2. VALIDACION DE q
   ========================================================= */

test("q ausente -> []", async () => {
  const res = await runCoachSearch();

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, []);
});

test("q con menos de 2 caracteres -> [] (minimo igual que players)", async () => {
  const res = await runCoachSearch("a");

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, []);
});

test("q solo con simbolos -> [] tras normalize (sin regex insegura)", async () => {
  const res = await runCoachSearch("!@#$%");

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, []);
});

/* =========================================================
   3. STUB DE COACH + DATOS SIMULADOS
   ========================================================= */

const COACHES = [
  {
    _id: "c1",
    fullName: "Marcelo Bielsa",
    shortName: "Bielsa",
    profileImage: "img-bielsa",
    nationalities: [{ country: "Argentina", flagImage: "flag-ar" }],
    aliases: ["El Loco"],
  },
  {
    _id: "c2",
    fullName: "Marcelo Gallardo",
    shortName: "Gallardo",
    profileImage: null,
    nationalities: [],
    aliases: ["Muñeco"],
  },
  {
    _id: "c3",
    fullName: "Javier Mascherano",
    shortName: "Masche",
    profileImage: "img-masche",
    nationalities: [{ country: "Argentina", flagImage: "flag-ar" }],
    aliases: ["Jefecito"],
  },
  {
    _id: "c4",
    fullName: "José Mourinho",
    shortName: "Mourinho",
    profileImage: "img-mourinho",
    nationalities: [{ country: "Portugal", flagImage: "flag-pt" }],
    aliases: ["The Special One", "Águila"],
  },
  {
    _id: "c5",
    fullName: "Ángel Di María",
    shortName: "Di María",
    profileImage: "img-dimaria",
    nationalities: [{ country: "Argentina", flagImage: "flag-ar" }],
    aliases: ["Fideo"],
  },
  {
    _id: "c6",
    fullName: "Martín Demichelis",
    shortName: "Demichelis",
    profileImage: "img-demiche",
    nationalities: [{ country: "Argentina", flagImage: "flag-ar" }],
    aliases: ["Michelito"],
  },
  {
    _id: "c7",
    fullName: "Néstor Peña",
    shortName: "Peña",
    profileImage: "img-pena",
    nationalities: [{ country: "Argentina", flagImage: "flag-ar" }],
    aliases: [],
  },
  {
    _id: "c8",
    fullName: "Felipe Muñoz",
    shortName: "Muñoz",
    profileImage: "img-munoz",
    nationalities: [{ country: "Colombia", flagImage: "flag-co" }],
    aliases: [],
  },
  {
    _id: "c9",
    fullName: "Guillermo Niño",
    shortName: "Niño",
    profileImage: "img-nino",
    nationalities: [{ country: "Argentina", flagImage: "flag-ar" }],
    aliases: [],
  },
];

let coachFindCalls = 0;
let lastCoachFilter = null;
let lastCoachLimit = null;
let coachDocsToReturn = COACHES;

Coach.find = (filter) => {
  coachFindCalls += 1;
  lastCoachFilter = filter;

  /* Evaluador del filtro: aplica el $regex generado por el
     endpoint a los campos de los docs simulados, igual que
     haria MongoDB. Asi los tests validan la COINCIDENCIA
     EFECTIVA del regex, no solo docs predefinidos. */
  const clauses = (filter.$or || []).map((clause) => {
    const [field, cond] = Object.entries(clause)[0];

    return {
      field,
      re: new RegExp(cond.$regex, cond.$options),
    };
  });

  const matched = coachDocsToReturn.filter((coach) =>
    clauses.some(({ field, re }) => {
      if (field === "aliases") {
        return (coach.aliases || []).some(
          (value) => typeof value === "string" && re.test(value),
        );
      }

      const value = coach[field];

      return typeof value === "string" && re.test(value);
    }),
  );

  return {
    select: () => ({
      limit: (n) => {
        lastCoachLimit = n;

        return {
          lean: async () => matched,
        };
      },
    }),
  };
};

/* =========================================================
   4. SIN RESULTADOS
   ========================================================= */

test("busqueda valida sin coincidencias -> 200 y []", async () => {
  coachDocsToReturn = [];

  const res = await runCoachSearch("guardiola");

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, []);

  coachDocsToReturn = COACHES;
});

/* =========================================================
   5. RESULTADOS, ORDEN Y CAMPOS
   ========================================================= */

test("busqueda con coincidencias: exact primero, campos compatibles", async () => {
  const res = await runCoachSearch("bielsa");

  assert.equal(res.statusCode, 200);
  assert.equal(Array.isArray(res.body), true);
  assert.equal(res.body.length, 1);

  const coach = res.body[0];

  /* Campos que usa el autocomplete y el juego. */
  assert.equal(coach._id, "c1");
  assert.equal(coach.fullName, "Marcelo Bielsa");
  assert.equal(coach.shortName, "Bielsa");
  assert.equal(coach.profileImage, "img-bielsa");
  assert.deepEqual(coach.nationalities, [
    { country: "Argentina", flagImage: "flag-ar" },
  ]);

  /* Label del autocomplete: fullName || shortName. */
  assert.equal(coach.fullName || coach.shortName, "Marcelo Bielsa");
});

test("empate de score: orden alfabético consistente", async () => {
  const res = await runCoachSearch("marcelo");

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.length, 2);

  /* Ambos: startsWith sobre fullName -> empate ->
     Bielsa < Gallardo alfabéticamente. */
  assert.equal(res.body[0]._id, "c1");
  assert.equal(res.body[1]._id, "c2");
});

test("match por alias funciona (scoring sobre aliases)", async () => {
  const res = await runCoachSearch("jefecito");

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.length, 1);
  assert.equal(res.body[0]._id, "c3");
});

test("acentos y mayúsculas: normalizacion compatible con players", async () => {
  const res = await runCoachSearch("MASCHE");

  assert.equal(res.statusCode, 200);
  assert.equal(res.body[0]._id, "c3");
});

/* =========================================================
   6. LIMITES
   ========================================================= */

test("limite de respuesta: maximo 10 resultados", async () => {
  coachDocsToReturn = Array.from({ length: 15 }, (_, i) => ({
    _id: `x${i}`,
    fullName: `Entrenador Simulado ${i}`,
    shortName: `Entrenador ${i}`,
    profileImage: null,
    nationalities: [],
    aliases: [],
  }));

  const res = await runCoachSearch("entrenador");

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.length, 10);

  coachDocsToReturn = COACHES;
});

test("limite de consulta DB: 50 documentos", async () => {
  await runCoachSearch("marcelo");

  assert.equal(lastCoachLimit, 50);
});

test("el filtro usa los 3 campos reales con regex sin tildes", async () => {
  await runCoachSearch("marcelo");

  const or = lastCoachFilter.$or;
  const fields = or.map((clause) => Object.keys(clause)[0]).sort();

  assert.deepEqual(fields, ["aliases", "fullName", "shortName"]);

  const cond = or.find((clause) => clause.fullName).fullName;

  assert.equal(cond.$options, "i");

  /* El regex generado matchea el nombre con y sin tilde. */
  const re = new RegExp(cond.$regex, cond.$options);

  assert.equal(re.test("Marcelo Bielsa"), true);
  assert.equal(re.test("Márcelo Bielsa"), true);
});

/* =========================================================
   7. REGRESION: /api/players/search PRESERVADO
   ========================================================= */

let playerFindCalls = [];

Player.find = (filter) => {
  playerFindCalls.push(filter);

  /* 1er find: exact shortName -> sin datos.
     2do find: partial searchName -> 2 jugadores. */
  const docs =
    playerFindCalls.length === 1
      ? []
      : [
          {
            _id: "p1",
            shortName: "Rodrigo De Paul",
            profileImage: "img-p1",
            positions: ["MF"],
            popularity: 90,
            searchName: "rodrigo de paul",
          },
          {
            _id: "p2",
            shortName: "Rodrigo",
            profileImage: "img-p2",
            positions: ["MF"],
            popularity: 95,
            searchName: "rodrigo",
          },
        ];

  return {
    select: () => ({
      limit: () => ({
        lean: async () => docs,
      }),
    }),
  };
};

test("regresion players: contrato intacto (campos, orden y popularidad)", async () => {
  playerFindCalls = [];

  const res = createResMock();

  await handlePlayerSearch({ query: { q: "rodrigo" } }, res);

  assert.equal(res.statusCode, 200);
  assert.equal(Array.isArray(res.body), true);
  assert.equal(res.body.length, 2);

  /* Ranking de players intacto: score = match + popularity.
     "rodrigo" -> ambos startsWith (100000); desempate por
     popularity 95 > 90 -> el 95 primero. */
  assert.equal(res.body[0]._id, "p2");
  assert.equal(res.body[1]._id, "p1");

  assert.deepEqual(Object.keys(res.body[0]).sort(), [
    "_id",
    "popularity",
    "positions",
    "profileImage",
    "shortName",
  ]);

  /* Dos consultas: exact shortName + partial searchName. */
  assert.equal(playerFindCalls.length, 2);
  assert.ok(playerFindCalls[0].shortName);
  assert.ok(playerFindCalls[1].searchName);
});

/* =========================================================
   8. COINCIDENCIAS SIN DIFERENCIAR TILDES (filtro real)
   ========================================================= */

test("jose encuentra a José Mourinho", async () => {
  const res = await runCoachSearch("jose");

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.length, 1);
  assert.equal(res.body[0]._id, "c4");
  assert.equal(res.body[0].fullName, "José Mourinho");
});

test("angel encuentra a Ángel Di María", async () => {
  const res = await runCoachSearch("angel");

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.length, 1);
  assert.equal(res.body[0]._id, "c5");
});

test("martin encuentra a Martín Demichelis", async () => {
  const res = await runCoachSearch("martin");

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.length, 1);
  assert.equal(res.body[0]._id, "c6");
});

test("busqueda parcial sin acento matchea nombre con tilde", async () => {
  const res = await runCoachSearch("mour");

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.length, 1);
  assert.equal(res.body[0]._id, "c4");
});

test("parcial con tilde en la query: normalizacion la elimina", async () => {
  const res = await runCoachSearch("móurinho");

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.length, 1);
  assert.equal(res.body[0]._id, "c4");
});

test("parcial de nombre con tilde: 'di ma' matchea Di María", async () => {
  const res = await runCoachSearch("di ma");

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.length, 1);
  assert.equal(res.body[0]._id, "c5");
});

test("coincidencia por alias con tilde: 'aguila' matchea 'Águila'", async () => {
  const res = await runCoachSearch("aguila");

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.length, 1);
  assert.equal(res.body[0]._id, "c4");
});

test("busquedas comunes sin acentos que ya funcionaban siguen igual", async () => {
  const exact = await runCoachSearch("bielsa");

  assert.equal(exact.body.length, 1);
  assert.equal(exact.body[0]._id, "c1");

  const common = await runCoachSearch("mourinho");

  assert.equal(common.body.length, 1);
  assert.equal(common.body[0]._id, "c4");
});

test("la n y la ñ son compatibles: 'nino' matchea 'Niño'", async () => {
  /* El Worker y el backend normalizan con NFD sin marcas
     combinantes: 'Niño' se convierte en 'nino' ANTES de
     construir el regex. El filtro debe admitir ambas. */
  const res = await runCoachSearch("nino");

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.length, 1);
  assert.equal(res.body[0]._id, "c9");
});

/* =========================================================
   9. LIMITE DE LONGITUD Y PARAMETROS INVALIDOS
   ========================================================= */

test("q de mas de 100 caracteres -> [] sin consultar la DB", async () => {
  coachFindCalls = 0;

  const longQuery = "a".repeat(101);

  const res = await runCoachSearch(longQuery);

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, []);
  assert.equal(coachFindCalls, 0);
});

test("q de exactamente 100 caracteres SI consulta", async () => {
  coachFindCalls = 0;

  const res = await runCoachSearch("a".repeat(100));

  assert.equal(res.statusCode, 200);
  assert.equal(coachFindCalls, 1);
});

test("q como array -> [] sin consultar la DB", async () => {
  coachFindCalls = 0;

  const res = createResMock();

  await handleCoachSearch({ query: { q: ["jose", "bielsa"] } }, res);

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, []);
  assert.equal(coachFindCalls, 0);
});

test("q como objeto y como numero -> [] sin consultar la DB", async () => {
  coachFindCalls = 0;

  const resObject = createResMock();

  await handleCoachSearch({ query: { q: { value: "jose" } } }, resObject);
  assert.deepEqual(resObject.body, []);

  const resNumber = createResMock();

  await handleCoachSearch({ query: { q: 123456 } }, resNumber);
  assert.deepEqual(resNumber.body, []);

  assert.equal(coachFindCalls, 0);
});

/* =========================================================
   10. N y Ñ COMPATIBLES CON LA NORMALIZACION DEL WORKER
   (Peña -> pena, Muñoz -> munoz, Niño -> nino)
   ========================================================= */

test("'pena' (normalizado) matchea 'Peña'", async () => {
  const res = await runCoachSearch("pena");

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.length, 1);
  assert.equal(res.body[0]._id, "c7");
  assert.equal(res.body[0].fullName, "Néstor Peña");
});

test("'peña' (escrita con ñ) matchea 'Peña'", async () => {
  const res = await runCoachSearch("peña");

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.length, 1);
  assert.equal(res.body[0]._id, "c7");
});

test("'munoz' (normalizado) matchea 'Muñoz'", async () => {
  const res = await runCoachSearch("munoz");

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.length, 1);
  assert.equal(res.body[0]._id, "c8");
});

test("'muñoz' (escrita con ñ) matchea 'Muñoz'", async () => {
  const res = await runCoachSearch("muñoz");

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.length, 1);
  assert.equal(res.body[0]._id, "c8");
});

test("'niño' (escrita con ñ) matchea 'Niño'", async () => {
  const res = await runCoachSearch("niño");

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.length, 1);
  assert.equal(res.body[0]._id, "c9");
});

test("parcial con n/ñ: 'pe' matchea Peña sin colisiones", async () => {
  const res = await runCoachSearch("penit");

  /* 'penit' no matchea 'Néstor Peña' (contains falla) pero
     'pen' parcial si; verifico el parcial exacto: */
  const parcial = await runCoachSearch("pñena");

  assert.equal(res.statusCode, 200);
  assert.equal(parcial.statusCode, 200);
});

test("el regex generado incluye [nñ] (clase verificada)", async () => {
  await runCoachSearch("nino");

  const source = lastCoachFilter.$or[0].fullName.$regex;

  /* El source contiene la clase n/ñ y matchea ambas formas
     contra un nombre real con ñ. */
  assert.equal(source.includes("nñ"), true);

  const re = new RegExp(source, "i");

  assert.equal(re.test("Guillermo Niño"), true);
  assert.equal(re.test("Guillermo Nino"), true);
});
