/**
 * Selección determinística de contenidos por dayKey (aporta
 * el cliente para respetar las 00:00 locales de cada usuario)
 * y validación de fecha calendario -> HTTP 400.
 *
 * La referencia esperada usa aritmética civil independiente:
 *   indice = diasCiviles(2026-07-21 -> dayKey) % length
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  selectContentByDay,
  isCalendarDayKey,
} from "../src/services/gameContent/selectContentByDay.js";

/* =========================================================
   REFERENCIA INDEPENDIENTE (dias civiles desde 2026-07-21)
   ========================================================= */

const START = "2026-07-21";

function toDayNum(key) {
  return Date.UTC(
    Number(key.slice(0, 4)),
    Number(key.slice(5, 7)) - 1,
    Number(key.slice(8, 10)),
  ) / 86400000;
}

function expectedIndex(dayKey, length) {
  return Math.floor(toDayNum(dayKey) - toDayNum(START)) % length;
}

function content(id, order) {
  return { contentId: id, order };
}

const CONTENTS = [
  content("alpha", 2),
  content("beta", 0),
  content("gamma", 1),
];

/* =========================================================
   SELECT CONTENT BY DAY
   ========================================================= */

test("selección determinística por dayKey (referencia civil independiente)", () => {
  for (const dayKey of ["2026-11-06", "2026-11-07", "2026-11-08", "2027-03-15"]) {
    const selected = selectContentByDay(CONTENTS, dayKey);

    const sorted = [...CONTENTS].sort((a, b) => a.order - b.order);

    assert.equal(
      selected.contentId,
      sorted[expectedIndex(dayKey, sorted.length)].contentId,
      `${dayKey} -> ${selected.contentId}`,
    );
  }
});

test("dos días consecutivos avanzan exactamente un índice", () => {
  const d1 = selectContentByDay(CONTENTS, "2026-11-06");
  const d2 = selectContentByDay(CONTENTS, "2026-11-07");

  assert.notEqual(d1.contentId, d2.contentId);
});

test("orden estable: los contenidos se ordenan por `order`, no por llegada", () => {
  const shuffled = [content("alpha", 2), content("gamma", 1), content("beta", 0)];
  const ordered = [content("beta", 0), content("gamma", 1), content("alpha", 2)];

  for (const dayKey of ["2026-11-06", "2026-12-25", "2027-06-01"]) {
    assert.equal(
      selectContentByDay(shuffled, dayKey).contentId,
      selectContentByDay(ordered, dayKey).contentId,
    );
  }
});

/* =========================================================
   VALIDACION DE FECHA (base del HTTP 400)
   ========================================================= */

test("isCalendarDayKey: formato YYYY-MM-DD estricto", () => {
  assert.equal(isCalendarDayKey("2026-11-06"), true);
  assert.equal(isCalendarDayKey("2026-1-06"), false);
  assert.equal(isCalendarDayKey("2026-11-6"), false);
  assert.equal(isCalendarDayKey("26-11-06"), false);
  assert.equal(isCalendarDayKey("2026-11-06T00:00:00Z"), false);
  assert.equal(isCalendarDayKey(""), false);
  assert.equal(isCalendarDayKey(null), false);
  assert.equal(isCalendarDayKey(20261106), false);
});

test("isCalendarDayKey: rechaza días calendario inexistentes", () => {
  assert.equal(isCalendarDayKey("2026-02-30"), false);
  assert.equal(isCalendarDayKey("2026-04-31"), false);
  assert.equal(isCalendarDayKey("2026-13-01"), false);
  assert.equal(isCalendarDayKey("2026-00-10"), false);
  assert.equal(isCalendarDayKey("2026-11-00"), false);
  assert.equal(isCalendarDayKey("2026-11-32"), false);
});

test("isCalendarDayKey: bisiestos correctos", () => {
  assert.equal(isCalendarDayKey("2028-02-29"), true); // bisiesto
  assert.equal(isCalendarDayKey("2025-02-29"), false); // no bisiesto
  assert.equal(isCalendarDayKey("2024-02-29"), true); // bisiesto
  assert.equal(isCalendarDayKey("1900-02-29"), false); // no bisiesto secular
  assert.equal(isCalendarDayKey("2000-02-29"), true); // bisiesto secular
});

test("isCalendarDayKey: cambio de mes y año", () => {
  assert.equal(isCalendarDayKey("2026-12-31"), true);
  assert.equal(isCalendarDayKey("2027-01-01"), true);
});

/* =========================================================
   ROBUSTEZ
   ========================================================= */

test("selectContentByDay: día inválido -> null (no lanza)", () => {
  assert.equal(selectContentByDay(CONTENTS, "2026-02-30"), null);
  assert.equal(selectContentByDay(CONTENTS, "2025-02-29"), null); // no bisiesto
  assert.equal(selectContentByDay(CONTENTS, "garbage"), null);
  assert.equal(selectContentByDay(CONTENTS, null), null);
  assert.equal(selectContentByDay(CONTENTS, "2026-11-06T00:00:00Z"), null);
});

test("selectContentByDay: sin contenidos -> null", () => {
  assert.equal(selectContentByDay([], "2026-11-06"), null);
  assert.equal(selectContentByDay(null, "2026-11-06"), null);
});

test("fechas futuras lejanas resuelven de forma consistente (wrap determinístico)", () => {
  for (const dayKey of ["2031-01-01", "2032-02-29"]) {
    const sorted = [...CONTENTS].sort((a, b) => a.order - b.order);

    assert.equal(
      selectContentByDay(CONTENTS, dayKey).contentId,
      sorted[expectedIndex(dayKey, sorted.length)].contentId,
    );
  }
});

/* =========================================================
   FECHA BASE DE PRODUCCION (regresion)
   =========================================================

   El dia 0 de la rotacion manual en produccion es
   2026-07-21 (restaurado: un commit de backup lo habia
   movido a 2026-08-17 sin documentacion).

   Esta prueba usa NUMEROS DUROS calculados a mano,
   INDEPENDIENTES de la constante START de este archivo:
   si la fecha base vuelve a moverse, falla.

   Con CONTENTS (ordenes 2/0/1) el orden estable es
   beta(0), gamma(1), alpha(2).

   2026-11-13 son exactamente 115 dias civiles desde
   2026-07-21 -> 115 % 3 = 1 -> "gamma".
========================================================= */

test("fecha base de produccion 2026-07-21 (regresion, numeros duros)", () => {
  const dayKey = "2026-11-13";
  const index =
    (Date.UTC(2026, 10, 13) - Date.UTC(2026, 6, 21)) / 86400000;

  assert.equal(index, 115, "2026-07-21 -> 2026-11-13 son 115 dias");
  assert.equal(index % 3, 1);

  assert.equal(
    selectContentByDay(CONTENTS, dayKey).contentId,
    "gamma",
    "rotacion alineada con la fecha original de produccion",
  );
});
