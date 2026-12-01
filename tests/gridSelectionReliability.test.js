/**
 * Tests de confiabilidad y eficiencia de la SELECCION de grids
 * - SIN MongoDB real (stubs de los 4 models del snapshot).
 *
 * Cubren:
 *   - Escenario duro de grid-clubs: columnas que cruzan las
 *     filas pero NO alcanzan popularity 5500 (umbral).
 *   - Solucion con nueve jugadores distintos (verificacion
 *     independiente del generador).
 *   - Limite de 50 jugadores por cuadrante y umbral 5500.
 *   - Caso imposible: todo bajo el umbral -> error controlado
 *     tras 50 intentos (batch nunca incompleto).
 *   - Regresion grid-leagues y grid-mixed.
 *   - Repetibilidad con aleatoriedad sembrada y variedad.
 *
 * Metricas [grid-benchmark] para comparar antes/despues.
 */
import test from "node:test";
import assert from "node:assert/strict";

import Player from "../src/models/Player.js";
import Club from "../src/models/Club.js";
import Competition from "../src/models/Competition.js";
import Achievement from "../src/models/Achievement.js";

import {
  generateGridClubsContent,
  generateGridLeaguesContent,
  generateGridMixedContent,
  resetSnapshotCacheForTests,
} from "../src/services/gameContent/generators/grid.js";

import {
  captureConsole,
  createRecord,
  installSnapshotStubs,
} from "./helpers/snapshotStubs.js";

/* ==== STUBS Y RANDOM SEMBRADO ==== */

function fakeQuery(result) {
  const query = {
    select() {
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

function installCustomStubs({ clubs, competitions, players }) {
  Player.find = () => fakeQuery(players);
  Club.find = () => fakeQuery(clubs);
  Competition.find = () => fakeQuery(competitions);
  Achievement.find = () => fakeQuery([]);
}

function mulberry32(seed) {
  let state = seed;

  return function random() {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function withSeed(seed, run) {
  const original = Math.random;
  Math.random = mulberry32(seed);

  try {
    return await run();
  } finally {
    Math.random = original;
  }
}

/* ==== VERIFICACION INDEPENDIENTE DEL PAYLOAD ==== */

function assertGridContract(content) {
  assert.equal(content.type, "generated");
  assert.equal(content.gameType, "grid-clubs");
  assert.equal(content.payload.maxValidPlayersPerCell, 50);
  assert.equal(content.payload.minPlayerPopularity, 5500);

  const { rows, cols, validPlayers } = content.payload;

  assert.equal(rows.length, 3);
  assert.equal(cols.length, 3);
  assert.equal(Object.keys(validPlayers).length, 9);

  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 3; col++) {
      const list = validPlayers[`${row}-${col}`];

      assert.ok(list.length >= 1, `celda ${row}-${col} vacia`);
      assert.ok(list.length <= 50, `celda ${row}-${col} excede 50 jugadores`);
      assert.ok(
        list[0].popularity >= 5500,
        `celda ${row}-${col} sin jugador conocido (top=${list[0].popularity})`,
      );
    }
  }

  assertDistinctSolution(validPlayers);
}

/* Matching bipartito propio del test: celdas -> jugadores. */
function assertDistinctSolution(validPlayers) {
  const cellIds = Object.values(validPlayers).map((list) =>
    list.map((player) => player._id),
  );

  assert.equal(cellIds.length, 9);

  const playerToCell = new Map();

  function assign(cellIndex, visited) {
    for (const playerId of cellIds[cellIndex]) {
      if (visited.has(playerId)) continue;

      visited.add(playerId);

      const previous = playerToCell.get(playerId);

      if (previous === undefined || assign(previous, visited)) {
        playerToCell.set(playerId, cellIndex);
        return true;
      }
    }

    return false;
  }

  for (let i = 0; i < cellIds.length; i++) {
    assert.ok(
      assign(i, new Set()),
      `sin solucion con nueve jugadores distintos (celda ${i})`,
    );
  }
}

/* ==== ESCENARIO DURO grid-clubs ====
   6 clubes "buenos" se cruzan entre si con popularity 9000;
   4 clubes "veneno" solo comparten jugadores de popularity
   1000: sus cruces existen (intersectan) pero NUNCA superan
   el umbral 5500. Solo las columnas buenas son viables.
   ========================================================= */

const GOOD_CLUBS = 6;
const POISON_CLUBS = 4;
const TOTAL_CLUBS = GOOD_CLUBS + POISON_CLUBS;

function clubScenario() {
  const clubs = [];
  const players = [];
  let playerSeq = 0;

  const clubId = (index) =>
    index < GOOD_CLUBS
      ? `good-club-${index}`
      : `poison-club-${index - GOOD_CLUBS}`;

  for (let i = 0; i < TOTAL_CLUBS; i++) {
    clubs.push({
      _id: clubId(i),
      name: `Club ${i}`,
      shortName: `C${i}`,
      probability: 0.9,
    });
  }

  const addPlayer = (popularity, clubIds) => {
    players.push({
      _id: `player-${String(playerSeq).padStart(4, "0")}`,
      fullName: `Jugador ${playerSeq}`,
      shortName: `J${playerSeq}`,
      popularity,
      clubs: clubIds,
      positions: ["DC"],
      nationalities: [{ name: "Argentina", code: "ARG" }],
    });

    playerSeq += 1;
  };

  /* Cruce bueno-bueno: siempre supera el umbral. */
  for (let i = 0; i < GOOD_CLUBS; i++) {
    for (let j = i + 1; j < GOOD_CLUBS; j++) {
      addPlayer(9000, [clubId(i), clubId(j)]);
    }
  }

  /* Cruce bueno-veneno y veneno-veneno: existe pero bajo el
     umbral (1000 / 800 < 5500). */
  for (let i = 0; i < GOOD_CLUBS; i++) {
    for (let p = GOOD_CLUBS; p < TOTAL_CLUBS; p++) {
      addPlayer(1000, [clubId(i), clubId(p)]);
    }
  }

  for (let p = GOOD_CLUBS; p < TOTAL_CLUBS; p++) {
    for (let q = p + 1; q < TOTAL_CLUBS; q++) {
      addPlayer(800, [clubId(p), clubId(q)]);
    }
  }

  return { clubs, competitions: [], players, clubId };
}

async function runClubsOnce(seed) {
  const captured = captureConsole();
  const startedAt = performance.now();

  try {
    const content = await withSeed(seed, () =>
      generateGridClubsContent({ context: "global", scopeId: "global" }),
    );

    const log = captured.entries.find(
      (entry) => entry.label === "[Grid] Grilla generada correctamente",
    );

    return {
      content,
      attempt: log?.fields?.attempt ?? null,
      durationMs: performance.now() - startedAt,
      error: null,
    };
  } catch (error) {
    return {
      content: null,
      attempt: null,
      durationMs: performance.now() - startedAt,
      error,
    };
  } finally {
    captured.restore();
  }
}

/* ==== 1. EXITO EN ESCENARIO DURO (30 semillas) ==== */

test("grid-clubs duro: 30/30 generaciones validas con intentos acotados", async () => {
  const scenario = clubScenario();
  const runs = [];
  const SEEDS = 30;

  for (let seed = 1; seed <= SEEDS; seed++) {
    resetSnapshotCacheForTests();
    installCustomStubs(scenario);
    runs.push(await runClubsOnce(seed));
  }

  const ok = runs.filter((run) => run.content);
  const attempts = ok.map((run) => run.attempt).filter((n) => n != null);
  const avgAttempt =
    attempts.length > 0
      ? attempts.reduce((sum, n) => sum + n, 0) / attempts.length
      : null;
  const avgMs =
    runs.reduce((sum, run) => sum + run.durationMs, 0) / runs.length;

  console.log(
    `[grid-benchmark] clubs-duro exito=${ok.length}/${SEEDS} ` +
      `intentosPromedio=${avgAttempt && avgAttempt.toFixed(1)} duracionPromedioMs=${avgMs.toFixed(1)}`,
  );

  assert.equal(
    ok.length,
    SEEDS,
    `solo ${ok.length}/${SEEDS} generaciones exitosas; ` +
      `primer error: ${runs.find((run) => run.error)?.error?.message}`,
  );

  const goodIds = new Set(
    Array.from({ length: GOOD_CLUBS }, (_, i) => scenario.clubId(i)),
  );

  for (const run of runs) {
    assertGridContract(run.content);

    /* Ningun club veneno puede aparecer en filas ni columnas. */
    for (const entity of [
      ...run.content.payload.rows,
      ...run.content.payload.cols,
    ]) {
      assert.ok(
        goodIds.has(entity._id),
        `entidad veneno seleccionada: ${entity._id}`,
      );
    }
  }

  /* Trabajo acotado: ninguna corrida agota los 50 intentos. */
  for (const attempt of attempts) {
    assert.ok(attempt <= 50, `intento fuera de rango: ${attempt}`);
  }
});

/* ==== 2. CASO IMPOSIBLE: TODO BAJO EL UMBRAL ==== */

test("grid-clubs imposible: error controlado tras 50 intentos (sin contenido parcial)", async () => {
  const clubs = [];
  const players = [];
  let playerSeq = 0;

  for (let i = 0; i < 6; i++) {
    clubs.push({
      _id: `low-club-${i}`,
      name: `Low ${i}`,
      shortName: `L${i}`,
      probability: 0.9,
    });
  }

  for (let i = 0; i < 6; i++) {
    for (let j = i + 1; j < 6; j++) {
      players.push({
        _id: `low-player-${playerSeq}`,
        fullName: `Low ${playerSeq}`,
        shortName: `LJ${playerSeq}`,
        popularity: 100, // muy por debajo de 5500
        clubs: [`low-club-${i}`, `low-club-${j}`],
        positions: ["DC"],
        nationalities: [{ name: "Argentina", code: "ARG" }],
      });

      playerSeq += 1;
    }
  }

  for (const seed of [1, 2, 3]) {
    resetSnapshotCacheForTests();
    installCustomStubs({ clubs, competitions: [], players });

    const run = await runClubsOnce(seed);

    assert.ok(run.error, `semilla ${seed} debio fallar`);
    assert.match(run.error.message, /No se pudo generar una grilla/);
    assert.match(
      run.error.message,
      /50 intentos/,
      'debe agotar exactamente MAX_GRID_ATTEMPTS',
    );
    assert.match(run.error.message, /5500/);
  }
});

/* ==== 3. REGRESION grid-leagues ==== */

test("grid-leagues: regresion con 6 ligas totalmente cruzadas", async () => {
  const competitions = [];
  const players = [];
  let playerSeq = 0;

  for (let i = 0; i < 6; i++) {
    competitions.push({
      _id: `league-${i}`,
      name: `Liga ${i}`,
      shortName: `LG${i}`,
      type: "league",
      scope: "global",
      probability: 0.9,
    });
  }

  for (let i = 0; i < 6; i++) {
    for (let j = i + 1; j < 6; j++) {
      players.push({
        _id: `league-player-${playerSeq}`,
        fullName: `Jugador ${playerSeq}`,
        shortName: `LJ${playerSeq}`,
        popularity: 9000,
        clubs: [],
        competitions: [`league-${i}`, `league-${j}`],
        positions: ["DC"],
        nationalities: [{ name: "Argentina", code: "ARG" }],
      });

      playerSeq += 1;
    }
  }

  resetSnapshotCacheForTests();
  installCustomStubs({ clubs: [], competitions, players });

  const captured = captureConsole();

  let content;

  try {
    content = await withSeed(7, () =>
      generateGridLeaguesContent({ context: "global", scopeId: "global" }),
    );
  } finally {
    captured.restore();
  }

  assert.equal(content.gameType, "grid-leagues");
  assert.equal(content.payload.rows.length, 3);
  assert.equal(content.payload.cols.length, 3);
  assert.equal(Object.keys(content.payload.validPlayers).length, 9);
  assert.equal(content.payload.maxValidPlayersPerCell, 50);
  assert.equal(content.payload.minPlayerPopularity, 5500);

  for (const list of Object.values(content.payload.validPlayers)) {
    assert.ok(list.length >= 1 && list.length <= 50);
    assert.ok(list[0].popularity >= 5500);
  }

  assertDistinctSolution(content.payload.validPlayers);
});

/* ==== 4. REGRESION grid-mixed ==== */

test("grid-mixed: regresion con stubs compartidos, limite de tipos y 9 distintos", async () => {
  resetSnapshotCacheForTests();
  installSnapshotStubs(createRecord(), { includeDetails: false });

  const captured = captureConsole();

  let content;

  try {
    content = await withSeed(11, () =>
      generateGridMixedContent({ context: "global", scopeId: "global" }),
    );
  } finally {
    captured.restore();
  }

  assert.equal(content.gameType, "grid-mixed");
  assert.equal(Object.keys(content.payload.validPlayers).length, 9);
  assert.equal(content.payload.maxValidPlayersPerCell, 50);
  assert.equal(content.payload.minPlayerPopularity, 5500);

  /* MIXED_MAX_PER_TYPE = 2 en filas + columnas. */
  const typeCounts = new Map();

  for (const entity of [...content.payload.rows, ...content.payload.cols]) {
    typeCounts.set(entity.type, (typeCounts.get(entity.type) || 0) + 1);
  }

  for (const [type, count] of typeCounts) {
    assert.ok(count <= 2, `tipo ${type} excede el limite: ${count}`);
  }

  for (const list of Object.values(content.payload.validPlayers)) {
    assert.ok(list.length >= 1 && list.length <= 50);
    assert.ok(list[0].popularity >= 5500);
  }

  assertDistinctSolution(content.payload.validPlayers);
});

/* ==== 5. REPETIBILIDAD Y VARIEDAD ==== */

test("grid-clubs: misma semilla repite la grilla; semillas distintas varian", async () => {
  const scenario = clubScenario();

  resetSnapshotCacheForTests();
  installCustomStubs(scenario);
  const first = await runClubsOnce(42);

  resetSnapshotCacheForTests();
  installCustomStubs(scenario);
  const second = await runClubsOnce(42);

  assert.ok(first.content && second.content);

  const signature = (content) =>
    [
      ...content.payload.rows.map((entity) => entity._id),
      "|",
      ...content.payload.cols.map((entity) => entity._id),
    ].join(",");

  assert.equal(
    signature(first.content),
    signature(second.content),
    "misma semilla debe producir la misma grilla",
  );

  const signatures = new Set();

  for (let seed = 100; seed < 112; seed++) {
    resetSnapshotCacheForTests();
    installCustomStubs(scenario);

    const run = await runClubsOnce(seed);

    assert.ok(run.content, `semilla ${seed} fallo: ${run.error?.message}`);
    signatures.add(signature(run.content));
  }

  assert.ok(
    signatures.size > 1,
    `sin variedad entre semillas distintas (${signatures.size} unica)`,
  );

  console.log(
    `[grid-benchmark] variedad=${signatures.size}/12 grillas distintas`,
  );
});
