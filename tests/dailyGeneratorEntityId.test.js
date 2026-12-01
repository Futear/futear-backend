/**
 * Tests de la propagacion de entityId en el dispatcher de
 * generadores diarios (sin MongoDB real: los Modelos mongoose
 * se reemplazan por stubs antes de cualquier query y las rutas
 * bajo test terminan en contenido determinista o en errores
 * CONOCIDOS, nunca en una conexion abierta).
 *
 * Contexto del fix: generateGameContent descartaba entityId
 * para todos los generadores salvo more-or-less-*. Bingo en
 * contexto club lo necesita para resolver el club REAL de
 * MongoDB y no la config del scope.
 *
 * Identificadores de prueba (diferenciados por diseno):
 *   SCOPE_ID  = _id de la CONFIG del scope   (config/scopes)
 *   ENTITY_ID = _id de la ENTIDAD real Mongo (Club del scope)
 */
import test from "node:test";
import assert from "node:assert/strict";

import Player from "../src/models/Player.js";
import Club from "../src/models/Club.js";
import Competition from "../src/models/Competition.js";
import Achievement from "../src/models/Achievement.js";

import { generateGameContent } from "../src/services/gameContent/generateGameContent.js";
import { buildDailyContentIdentity } from "../src/services/gameContent/daily/identity.js";

const SCOPE_ID = "68429af7587b60bfbe49342a";
const ENTITY_ID = "68429af7587b60bfbe49342b"; // club FutCuervo
const DAY = "2026-11-10";

/* =========================================================
   STUBS DE QUERY SIN CONEXION
   (contrato de los generadores: find(...) -> select(...).lean()
   y Player.aggregate(...) -> Promise)
   ========================================================= */

function fakeQuery(result) {
  const query = {
    select() {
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

/*
 * Snapshot determinista compartido por el archivo: 1 club real,
 * sin jugadores. El snapshot de bingo se cachea 5 min en su
 * modulo, asi que TODOS los tests de este archivo comparten el
 * mismo escenario (independiente del orden).
 */
Player.find = () => fakeQuery([]);
Player.aggregate = () => Promise.resolve([]);
Competition.find = () => fakeQuery([]);
Achievement.find = () => fakeQuery([]);
Club.find = () =>
  fakeQuery([{ _id: ENTITY_ID, name: "FutCuervo", probability: 1 }]);

/* =========================================================
   1. BINGO EN CONTEXTO CLUB: TRANSMISION DE entityId
   ========================================================= */

test("bingo club: entityId identifica el club REAL y rechaza un pool insuficiente", async () => {
  await assert.rejects(
    generateGameContent({
      gameType: "bingo",
      context: "club",
      scopeId: SCOPE_ID,
      entityId: ENTITY_ID,
    }),
    (err) => {
      assert.ok(err instanceof Error);

      assert.ok(
        !err.message.includes("requiere entityId"),
        "entityId debe llegar correctamente al generador",
      );

      assert.ok(
        !err.message.includes("No se encontró el club"),
        "el club debe resolverse mediante entityId, no scopeId",
      );

      assert.match(
        err.message,
        /No hay suficientes jugadores con pasado en/,
        "un club sin jugadores elegibles debe fallar de forma controlada",
      );

      assert.match(
        err.message,
        /0\/9/,
        "el snapshot vacío debe producir cero jugadores elegibles",
      );

      return true;
    },
  );
});

test("bingo club SIN entityId: el guard del propio generador sigue intacto", async () => {
  await assert.rejects(
    generateGameContent({
      gameType: "bingo",
      context: "club",
      scopeId: SCOPE_ID,
    }),
    /El contexto club requiere entityId/,
  );
});

/* =========================================================
   2. BINGO EN CONTEXTO GLOBAL: NO REQUIERE NI USA entityId
   ========================================================= */

test("bingo global: sin la rama club, el flujo no exige entityId y avanza igual", async () => {
  await assert.rejects(
    generateGameContent({
      gameType: "bingo",
      context: "global",
      scopeId: SCOPE_ID,
      entityId: ENTITY_ID,
    }),
    (err) => {
      assert.ok(err instanceof Error);
      assert.ok(
        !err.message.includes("requiere entityId"),
        "global no debe exigir entityId",
      );
      assert.ok(
        !err.message.includes("No se encontró el club"),
        "global no debe buscar el club del entityId",
      );
      assert.ok(
        err.message.includes("No se pudo generar una grilla"),
        "mismo snapshot compartido: global llega a la fase de grilla",
      );
      return true;
    },
  );
});

/* =========================================================
   3. GRID: SIN REGRESION + scopeId/entityId DIFERENCIADOS
   ========================================================= */

test("grid en club: corto-circuito sin queries; scopeId conserva su identidad y no se pisa con entityId", async () => {
  const content = await generateGameContent({
    gameType: "grid-clubs",
    context: "club",
    scopeId: SCOPE_ID,
    entityId: ENTITY_ID,
  });

  assert.ok(content);
  assert.equal(content.gameType, "grid-clubs");
  assert.equal(content.scopeId, SCOPE_ID);
  assert.notEqual(content.scopeId, ENTITY_ID);
  assert.ok(!("entityId" in content));
});

/* =========================================================
   4. TEAM: SIN REGRESION CON entityId EN LA FIRMA
   ========================================================= */

test("team-elite global: sin ligas termina en empty content determinista; scopeId preservado", async () => {
  const content = await generateGameContent({
    gameType: "team-elite",
    context: "global",
    scopeId: SCOPE_ID,
    entityId: ENTITY_ID,
  });

  assert.ok(content);
  assert.equal(content.gameType, "team-elite");
  assert.equal(content.context, "global");
  assert.equal(content.scopeId, SCOPE_ID);
  assert.ok(!("entityId" in content));
  assert.deepEqual(content.payload, { entries: [] });
});

/* =========================================================
   5. MORE-OR-LESS: TRANSMISION PREEXISTENTE SIN CAMBIOS
   ========================================================= */

test("more-or-less competition: el entityId sigue viajando (seed) y scopeId no es reemplazado", async () => {
  const content = await generateGameContent({
    gameType: "more-or-less-goals",
    context: "competition",
    scopeId: SCOPE_ID,
    entityId: ENTITY_ID,
  });

  assert.ok(content);
  assert.equal(content.gameType, "more-or-less-goals");
  assert.equal(content.scopeId, SCOPE_ID);
  assert.ok(!("entityId" in content));
  assert.ok(
    content.seed.startsWith(`competition-${ENTITY_ID}-goals-`),
    `seed=${content.seed}`,
  );
});

/* =========================================================
   6. IDENTIDAD DIARIA: SIN CAMBIO POR EL FIX
   ========================================================= */

test("la identidad diaria sigue separando scopeId y entityId", () => {
  const identity = buildDailyContentIdentity({
    gameType: "bingo",
    context: "club",
    scopeId: SCOPE_ID,
    entityId: ENTITY_ID,
    day: DAY,
  });

  assert.ok(identity);
  assert.equal(identity.scopeId, SCOPE_ID);
  assert.equal(identity.entityId, ENTITY_ID);
  assert.notEqual(identity.scopeId, identity.entityId);

  const otherClubIdentity = buildDailyContentIdentity({
    gameType: "bingo",
    context: "club",
    scopeId: SCOPE_ID,
    entityId: "aaaaaaaaaaaaaaaaaaaaaaaa",
    day: DAY,
  });

  assert.ok(otherClubIdentity);
  assert.notEqual(otherClubIdentity.entityId, identity.entityId);
});
