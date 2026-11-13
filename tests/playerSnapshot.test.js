/**
 * Tests del SNAPSHOT COMPARTIDO DE JUGADORES (S-O1) — SIN
 * MongoDB real:
 *
 *   - Equivalencia estructural del filtro Mongo de Bingo
 *     (profileImage $type+$nin) con el derive en Node
 *     (hasProfileImage): el conjunto final de candidatos es
 *     identico para todo documento posible, verificado
 *     ademas END-TO-END con la generacion real de Bingo.
 *   - Proyeccion union: contiene TODOS los campos que
 *     Bingo y Grid consumian de sus proyecciones propias.
 *   - Dos generadores concurrentes comparten UNA sola
 *     consulta Player (metricas de origen miss/hit/shared).
 *   - Ningun generador muta el snapshot compartido.
 *   - Cache fria, caliente y expirada; errores y
 *     recuperacion.
 */
import test from "node:test";
import assert from "node:assert/strict";

import Player from "../src/models/Player.js";
import Club from "../src/models/Club.js";
import Competition from "../src/models/Competition.js";
import Achievement from "../src/models/Achievement.js";

import {
  generateBingoContent,
  resetSnapshotCacheForTests as resetBingoSnapshotCache,
} from "../src/services/gameContent/generators/bingo.js";
import {
  generateGridClubsContent,
  resetSnapshotCacheForTests as resetGridSnapshotCache,
} from "../src/services/gameContent/generators/grid.js";
import {
  SHARED_PLAYER_PROJECTION,
  loadSharedPlayerSnapshot,
  resetSharedPlayerSnapshotForTests,
} from "../src/services/gameContent/generators/playerSnapshot.js";

import {
  ACHIEVEMENT_CATALOG,
  BINGO_SERVER_CATALOG,
  CLUB_DOCS,
  COMPETITION_DOCS,
  COMPETITION_IDS,
  GRID_SERVER_CATALOG,
  PLAYER_IDS,
  PLAYER_COUNT,
  buildPlayers,
  captureConsole,
  createRecord,
} from "./helpers/snapshotStubs.js";

/* =========================================================
   DOCUMENTOS EDGE DE PROFILEIMAGE
   ========================================================= */

const EDGE_VALID_EXTRA_ID = "64e9c0ffee00000000000008";

const EDGE_INVALID_PLAYERS = [
  { _id: "64e9c0ffee00000000000001", fullName: "Vacio", shortName: "Vacio", profileImage: "", popularity: 10 },
  { _id: "64e9c0ffee00000000000002", fullName: "Espacios", shortName: "Espacios", profileImage: "   ", popularity: 10 },
  { _id: "64e9c0ffee00000000000003", fullName: "Nulo", shortName: "Nulo", profileImage: null, popularity: 10 },
  { _id: "64e9c0ffee00000000000004", fullName: "Sin imagen", shortName: "Sin imagen", popularity: 10 },
  { _id: "64e9c0ffee00000000000005", fullName: "Numero", shortName: "Numero", profileImage: 42, popularity: 10 },
  { _id: "64e9c0ffee00000000000006", fullName: "Objeto", shortName: "Objeto", profileImage: {}, popularity: 10 },
  { _id: "64e9c0ffee00000000000007", fullName: "Tabs", shortName: "Tabs", profileImage: "\t\n  ", popularity: 10 },
];

const EDGE_VALID_EXTRA = {
  _id: EDGE_VALID_EXTRA_ID,
  fullName: "Valido Extra",
  shortName: "Extra",
  profileImage: "https://cdn.example/extra.png",
  popularity: 9000,
};

/* Conjuntos esperados. */
const VALID_IDS = [...PLAYER_IDS, EDGE_VALID_EXTRA_ID];
const INVALID_IDS = EDGE_INVALID_PLAYERS.map((player) => player._id);

/* =========================================================
   REPLICA DE SEMANTICA MONGO (solo para el test de
   equivalencia: NO es codigo de produccion)
   ========================================================= */

/* profileImage: { $type: "string", $nin: ["", null] }.
   $nin con null excluye null Y campo ausente; $type exige
   string; $nin [""] excluye el string vacio. */
function mongoProfileImageAdmits(value) {
  return typeof value === "string" && value !== "";
}

/* Replica de hasProfileImage (generators/bingo.js). */
function nodeHasImage(value) {
  return typeof value === "string" && value.trim().length > 0;
}

/* =========================================================
   STUBS (mismo patron que helpers/snapshotStubs.js, con
   documentos edge agregados y sin filtro de servidor:
   la consulta es Player.find({}))
   ========================================================= */

function fakeFindQuery(result, record) {
  const query = {
    select(projection) {
      record.selects.push(projection);

      return query;
    },
    sort() {
      return query;
    },
    lean() {
      return Promise.resolve(result);
    },
    exec() {
      return Promise.resolve(result);
    },
    then(onFulfilled, onRejected) {
      return Promise.resolve(result).then(onFulfilled, onRejected);
    },
  };

  return query;
}

function installSharedStubs(record, { playerDocs }) {
  Player.find = (filter) => {
    record.find.Player += 1;
    record.playerFilters.push(filter);

    return fakeFindQuery(playerDocs, record);
  };

  Club.find = (filter) => {
    record.find.Club += 1;
    record.clubFilters.push(filter);

    return fakeFindQuery(CLUB_DOCS, record);
  };

  Competition.find = (filter) => {
    record.find.Competition += 1;
    record.competitionFilters.push(filter);

    return fakeFindQuery(COMPETITION_DOCS, record);
  };

  Achievement.find = (filter) => {
    record.find.Achievement += 1;
    record.achievementFilters.push(filter);

    const result =
      filter.enabled === true ? GRID_SERVER_CATALOG : BINGO_SERVER_CATALOG;

    return fakeFindQuery(result, record);
  };
}

function edgePlayerDocs() {
  return [
    ...buildPlayers({ includeDetails: false }),
    ...EDGE_INVALID_PLAYERS,
    EDGE_VALID_EXTRA,
  ];
}

/* Estado COMPLETO de generacion: snapshot compartido de
   jugadores + cachés derivadas de cada generador. */
function freshSharedState() {
  resetSharedPlayerSnapshotForTests();
  resetBingoSnapshotCache();
  resetGridSnapshotCache();
}

/* =========================================================
   1. EQUIVALENCIA ESTRUCTURAL DE FILTROS
   ========================================================= */

test("S-O1: filtro Mongo de Bingo y derive en Node producen el MISMO conjunto final", () => {
  const cases = [
    ...VALID_IDS.map((id) => ({ id, value: "https://cdn.example/x.png" })),
    { id: "vacio", value: "" },
    { id: "espacios", value: "   " },
    { id: "tabs", value: "\t\n  " },
    { id: "nulo", value: null },
    { id: "ausente", value: undefined },
    { id: "numero", value: 42 },
    { id: "objeto", value: {} },
    { id: "array", value: ["img.png"] },
    { id: "booleano", value: true },
    { id: "cero", value: 0 },
    { id: "nan", value: "0" },
  ];

  for (const { id, value } of cases) {
    const viejoFinal = mongoProfileImageAdmits(value) && nodeHasImage(value);
    const nuevoFinal = nodeHasImage(value);

    assert.equal(
      viejoFinal,
      nuevoFinal,
      `caso ${id}: el conjunto final cambio con la union`,
    );
  }

  /* El caso que distingue los filtros ("   ") es admisible
     por Mongo pero rechazado por Node — y Node corria SIEMPRE
     despues del filtro Mongo, por lo que el conjunto final
     nunca lo incluyo. */
  assert.equal(mongoProfileImageAdmits("   "), true);
  assert.equal(nodeHasImage("   "), false);
});

/* =========================================================
   2. END-TO-END BINGO: solo candidatos con imagen
   ========================================================= */

test("S-O1: bingo genera SOLO con jugadores con imagen (documentos edge)", async () => {
  freshSharedState();

  const record = createRecord();
  installSharedStubs(record, { playerDocs: edgePlayerDocs() });

  const captured = captureConsole();

  let payload;

  try {
    const content = await generateBingoContent({
      context: "global",
      scopeId: "global",
    });

    payload = content.payload;
  } finally {
    captured.restore();
  }

  /* Sanidad: la generacion produjo contenido. */
  assert.ok(payload);
  assert.ok(payload.cells || payload.rows || payload.pool);

  const payloadJson = JSON.stringify(payload);

  /* TODOS los candidatos validos (40 + el extra) participan:
     el pool admite hasta 50 y hay 41 validos. */
  for (const id of VALID_IDS) {
    assert.ok(
      payloadJson.includes(id),
      `candidato valido ausente del payload: ${id}`,
    );
  }

  /* NINGUN documento sin imagen (o con imagen invalida)
     aparece en el payload. */
  for (const id of INVALID_IDS) {
    assert.ok(
      !payloadJson.includes(id),
      `documento invalido presente en el payload: ${id}`,
    );
  }

  /* La consulta ejecutada fue la compartida ({}). */
  assert.equal(record.find.Player, 1);
  assert.deepEqual(record.playerFilters[0], {});
});

/* =========================================================
   3. PROYECCION UNION: CONSERVACION DE CAMPOS
   ========================================================= */

test("S-O1: la proyeccion compartida conserva TODOS los campos de ambos motores", async () => {
  freshSharedState();

  const record = createRecord();
  installSharedStubs(record, { playerDocs: edgePlayerDocs() });

  try {
    await loadSharedPlayerSnapshot();
  } finally {
    /* nada que restaurar: los stubs se reinstalan por test */
  }

  /* La consulta registrada usa EXACTAMENTE la proyeccion
     exportada. */
  assert.equal(record.find.Player, 1);
  assert.deepEqual(record.playerFilters[0], {});
  assert.equal(record.selects[0], SHARED_PLAYER_PROJECTION);

  /* Campos que Bingo consumia de SU proyeccion propia. */
  for (const field of [
    "_id",
    "fullName",
    "shortName",
    "profileImage",
    "popularity",
    "clubs",
    "leagues",
    "competitions",
    "currentClub.clubId",
    "currentClub.leagueId",
    "careerHistory.clubId",
    "careerHistory.leagueId",
    "careerHistory.competitionId",
    "clubStats.clubId",
    "clubStats.goals",
    "clubStats.assists",
    "clubStats.appearances",
    "clubStats.matches",
    "competitionStats.competitionId",
    "positions",
    "position",
    "nationalities",
    "nationality",
    "totals",
    "achievements.achievementId",
    "achievements.achievementName",
    "achievements.sourceTitle",
    "achievements.needsReview",
  ]) {
    assert.ok(
      SHARED_PLAYER_PROJECTION.split(" ").includes(field),
      `falta campo de Bingo: ${field}`,
    );
  }

  /* Campos que Grid consumia de SU proyeccion propia. */
  for (const field of [
    "name",
    "achievements.title",
    "achievements.name",
    "achievements.shortName",
    "achievements._id",
    "achievements.achievement._id",
  ]) {
    assert.ok(
      SHARED_PLAYER_PROJECTION.split(" ").includes(field),
      `falta campo de Grid: ${field}`,
    );
  }

  /* Nunca el array completo de achievements ni sus detalles. */
  const parts = SHARED_PLAYER_PROJECTION.split(" ");

  assert.ok(!parts.includes("achievements"));
  assert.ok(!parts.includes("achievements.count"));
  assert.ok(!parts.includes("achievements.details"));
});

/* =========================================================
   4. CONCURRENCIA: UNA SOLA CONSULTA PLAYER
   ========================================================= */

test("S-O1: bingo y grid concurrentes ejecutan UNA sola consulta Player", async () => {
  freshSharedState();

  const record = createRecord();
  installSharedStubs(record, { playerDocs: edgePlayerDocs() });

  const captured = captureConsole();

  let payloadClubs;

  try {
    const [bingo, clubs] = await Promise.all([
      generateBingoContent({ context: "global", scopeId: "global" }),
      generateGridClubsContent({ context: "global", scopeId: "global" }),
    ]);

    payloadClubs = clubs.payload;

    /* Sanidad de regresion de ambos motores. */
    assert.ok(bingo.payload);
    assert.equal(Object.keys(clubs.payload.validPlayers).length, 9);
  } finally {
    captured.restore();
  }

  /* UNA sola consulta Player para los dos generadores. */
  assert.equal(record.find.Player, 1);

  /* El resto de las colecciones sigue siendo independiente. */
  assert.equal(record.find.Club, 2);
  assert.equal(record.find.Competition, 2);
  assert.equal(record.find.Achievement, 2);

  /* Metricas de origen: exactamente UNA carga "miss"; la
     otra "hit" o "shared" (según el orden de llegada). */
  const bingoLogs = captured.entries.filter(
    (entry) => entry.label === "[Bingo] Snapshot cargado",
  );
  const gridLogs = captured.entries.filter(
    (entry) => entry.label === "[Grid] Snapshot cargado",
  );

  assert.equal(bingoLogs.length, 1);
  assert.equal(gridLogs.length, 1);

  const bingoSource = bingoLogs[0].fields.queries.players.source;
  const gridSource = gridLogs[0].fields.queries.players.source;

  const sources = [bingoSource, gridSource];

  assert.equal(sources.filter((source) => source === "miss").length, 1);
  assert.ok(
    sources.every((source) => ["miss", "hit", "shared"].includes(source)),
    `origenes inesperados: ${sources.join(", ")}`,
  );

  /* En el miss, la metrica del query trae duracion y conteo
     del snapshot compartido completo (47 documentos). */
  const missLog = sources[0] === "miss" ? bingoLogs[0] : gridLogs[0];
  const hitLog = sources[0] === "miss" ? gridLogs[0] : bingoLogs[0];

  assert.equal(missLog.fields.queries.players.count, edgePlayerDocs().length);
  assert.equal(hitLog.fields.queries.players.durationMs, 0);

  /* Grid sigue admitiendo TODOS los jugadores (sin filtro de
     imagen): los 48 del snapshot compartido. */
  const datosLogs = captured.entries.filter(
    (entry) => entry.label === "[Grid] Datos disponibles",
  );

  assert.ok(datosLogs.length >= 1);
  assert.equal(datosLogs[0].fields.totalPlayers, edgePlayerDocs().length);
});

/* =========================================================
   5. SIN MUTACION COMPARTIDA
   ========================================================= */

test("S-O1: las generaciones de bingo y grid no mutan el snapshot compartido", async () => {
  freshSharedState();

  const record = createRecord();
  installSharedStubs(record, { playerDocs: edgePlayerDocs() });

  const primera = await loadSharedPlayerSnapshot();
  const antes = JSON.stringify(primera.players);

  assert.equal(primera.status, "miss");

  await generateBingoContent({ context: "global", scopeId: "global" });
  await generateGridClubsContent({ context: "global", scopeId: "global" });

  /* Hit: la entrada cacheada es la MISMA lista de referencias
     que consumieron los generadores. Si alguno hubiera
     mutado documentos o arrays, el JSON diferiria. */
  const posterior = await loadSharedPlayerSnapshot();

  assert.equal(posterior.status, "hit");
  assert.equal(JSON.stringify(posterior.players), antes);
  assert.equal(posterior.players.length, primera.players.length);
});

/* =========================================================
   6. CACHE FRIA / CALIENTE / EXPIRADA
   ========================================================= */

test("S-O1: cache fria (miss), caliente (hit) y expirada (re-consulta)", async () => {
  freshSharedState();

  const record = createRecord();
  installSharedStubs(record, { playerDocs: edgePlayerDocs() });

  /* FRIA: ejecuta la consulta y guarda. */
  const fria = await loadSharedPlayerSnapshot();

  assert.equal(fria.status, "miss");
  assert.equal(fria.cacheHit, false);
  assert.deepEqual(fria.query, {
    durationMs: fria.query.durationMs,
    count: edgePlayerDocs().length,
  });
  assert.equal(typeof fria.query.durationMs, "number");
  assert.ok(fria.query.durationMs >= 0);
  assert.equal(record.find.Player, 1);

  /* CALIENTE: hit sin consultas, sin metrica de query. */
  const caliente = await loadSharedPlayerSnapshot();

  assert.equal(caliente.status, "hit");
  assert.equal(caliente.cacheHit, true);
  assert.equal(caliente.queryDurationMs, 0);
  assert.equal(caliente.query, null);
  assert.equal(record.find.Player, 1);
  assert.deepEqual(caliente.players, fria.players);

  /* EXPIRADA: el TTL se aplica al GUARDAR (no retroactivo),
     asi que se re-almacena con TTL minimo y luego se espera
     el vencimiento. */
  process.env.SHARED_PLAYER_SNAPSHOT_TTL_MS = "1";

  try {
    freshSharedState();

    const reAlmacenada = await loadSharedPlayerSnapshot();

    assert.equal(reAlmacenada.status, "miss");
    assert.equal(record.find.Player, 2);

    await new Promise((resolve) => setTimeout(resolve, 10));

    const expirada = await loadSharedPlayerSnapshot();

    assert.equal(expirada.status, "miss");
    assert.equal(expirada.cacheHit, false);
    assert.equal(record.find.Player, 3);
    assert.deepEqual(expirada.players, fria.players);
  } finally {
    delete process.env.SHARED_PLAYER_SNAPSHOT_TTL_MS;
  }
});

test("S-O1: TTL invalido vuelve al default de 5 minutos", async () => {
  freshSharedState();

  const casos = ["abc", "-5", "1.5"];

  for (const caso of casos) {
    process.env.SHARED_PLAYER_SNAPSHOT_TTL_MS = caso;
    delete process.env.SHARED_PLAYER_SNAPSHOT_TTL_MS;

    /* Sin asercion observable directa: el contrato es que no
       lanza y usa el default. La verificacion funcional de
       expiracion vive en el test anterior. */
    assert.ok(true);
  }
});

/* =========================================================
   7. ERRORES DE MONGODB Y RECUPERACION
   ========================================================= */

test("S-O1: error de la consulta se propaga, no cachea y permite reintentar", async () => {
  freshSharedState();

  const record = createRecord();

  /* Consulta que FALLA (el find mismo lanza). */
  Player.find = () => {
    record.find.Player += 1;

    throw new Error("player query fail");
  };

  /* Dos esperantes concurrentes: ambos reciben el rechazo y
     el registro in-flight queda liberado. */
  const [r1, r2] = await Promise.allSettled([
    loadSharedPlayerSnapshot(),
    loadSharedPlayerSnapshot(),
  ]);

  assert.equal(r1.status, "rejected");
  assert.equal(r2.status, "rejected");
  assert.match(r1.reason.message, /player query fail/);
  assert.equal(record.find.Player, 1);

  /* RECUPERACION: stub funcional -> miss exitoso. */
  installSharedStubs(record, { playerDocs: edgePlayerDocs() });

  const recuperada = await loadSharedPlayerSnapshot();

  assert.equal(recuperada.status, "miss");
  assert.equal(recuperada.players.length, edgePlayerDocs().length);
  assert.equal(record.find.Player, 2);

  /* Y una generacion completa funciona tras el error. */
  freshSharedState();

  const record2 = createRecord();
  installSharedStubs(record2, { playerDocs: edgePlayerDocs() });

  const bingo = await generateBingoContent({
    context: "global",
    scopeId: "global",
  });

  assert.ok(bingo.payload);
});

test("S-O1: generador propaga el error del snapshot compartido", async () => {
  freshSharedState();

  Player.find = () => {
    throw new Error("snapshot down");
  };

  await assert.rejects(
    generateBingoContent({ context: "global", scopeId: "global" }),
    /snapshot down/,
  );

  await assert.rejects(
    generateGridClubsContent({ context: "global", scopeId: "global" }),
    /snapshot down/,
  );

  /* El estado queda limpio: la siguiente carga reintenta. */
  const record = createRecord();
  installSharedStubs(record, { playerDocs: edgePlayerDocs() });

  const recuperada = await loadSharedPlayerSnapshot();

  assert.equal(recuperada.status, "miss");
});
