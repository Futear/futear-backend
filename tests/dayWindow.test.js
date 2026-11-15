/**
 * Ventana de dias permitida para el `day` del batch.
 *
 * Tests PUROS y deterministas: el instante de referencia
 * (nowMs) se inyecta, NO se usa el reloj real. La TZ de
 * referencia es America/Argentina/Buenos_Aires (medianoche
 * civil = 03:00Z).
 *
 * Default de produccion: [hoy - 1, hoy + 2].
 *   - localDay de cualquier visitante: dentro.
 *   - cambio de dia (tolerancia): dentro.
 *   - pre-warm (dia siguiente): dentro.
 *   - enumeracion de fechas: rechazada.
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_PAST_DAYS,
  DEFAULT_FUTURE_DAYS,
  getZoneDayKey,
  isDayKeyWithinAllowedWindow,
  resolveDayWindowFromEnv,
} from "../src/services/gameContent/daily/dayWindow.js";

/* 2026-11-15T10:00:00Z (domingo, dia civil 2026-11-15 en BA). */
const NOW = Date.UTC(2026, 10, 15, 10, 0, 0);

test("defaults de produccion: hoy - 1 .. hoy + 2", () => {
  assert.equal(DEFAULT_PAST_DAYS, 1);
  assert.equal(DEFAULT_FUTURE_DAYS, 2);
});

test("getZoneDayKey: dia civil en America/Argentina/Buenos_Aires", () => {
  assert.equal(getZoneDayKey(NOW), "2026-11-15");

  /* Medianoche BA del 15 (2026-11-15T03:00Z) ya es dia 15. */
  assert.equal(getZoneDayKey(Date.UTC(2026, 10, 15, 3, 0, 0)), "2026-11-15");

  /* Un instante antes de medianoche BA sigue siendo dia 14. */
  assert.equal(getZoneDayKey(Date.UTC(2026, 10, 15, 2, 59, 59)), "2026-11-14");
});

test("ventana default: acepta hoy, ayer y los 2 dias futuros", () => {
  assert.equal(isDayKeyWithinAllowedWindow("2026-11-15", NOW), true);
  assert.equal(isDayKeyWithinAllowedWindow("2026-11-14", NOW), true);
  assert.equal(isDayKeyWithinAllowedWindow("2026-11-16", NOW), true);
  assert.equal(isDayKeyWithinAllowedWindow("2026-11-17", NOW), true);
});

test("ventana default: rechaza enumeracion de fechas", () => {
  assert.equal(isDayKeyWithinAllowedWindow("2026-11-13", NOW), false);
  assert.equal(isDayKeyWithinAllowedWindow("2026-11-18", NOW), false);
  assert.equal(isDayKeyWithinAllowedWindow("2026-01-01", NOW), false);
  assert.equal(isDayKeyWithinAllowedWindow("2030-12-31", NOW), false);
});

test("formato y fechas inexistentes: rechazados", () => {
  assert.equal(isDayKeyWithinAllowedWindow("2026-02-30", NOW), false);
  assert.equal(isDayKeyWithinAllowedWindow("15-11-2026", NOW), false);
  assert.equal(isDayKeyWithinAllowedWindow("", NOW), false);
  assert.equal(isDayKeyWithinAllowedWindow(null, NOW), false);
});

test("transicion de medianoche: el day de AYER sigue valido y el day VIEJO deja de servir como hoy", () => {
  /* 1 minuto antes de medianoche BA: hoy = 2026-11-14. */
  const beforeMidnight = Date.UTC(2026, 10, 15, 2, 59, 0);
  /* 1 minuto despues: hoy = 2026-11-15. */
  const afterMidnight = Date.UTC(2026, 10, 15, 3, 1, 0);

  /* Antes de medianoche el visitante pide su localDay 14. */
  assert.equal(isDayKeyWithinAllowedWindow("2026-11-14", beforeMidnight), true);
  assert.equal(isDayKeyWithinAllowedWindow("2026-11-15", beforeMidnight), true);

  /* Despues de medianoche el visitante nuevo pide 15; el
     pedido 14 sigue tolerado (hoy - 1) para no romper
     requests en vuelo del cambio de dia. */
  assert.equal(isDayKeyWithinAllowedWindow("2026-11-15", afterMidnight), true);
  assert.equal(isDayKeyWithinAllowedWindow("2026-11-14", afterMidnight), true);
  /* Y el 13 (que era aceptable el dia anterior) ya no. */
  assert.equal(isDayKeyWithinAllowedWindow("2026-11-13", afterMidnight), false);
});

test("pre-warm: el dia siguiente pedido cerca de medianoche siempre es valido", () => {
  /* 23:30 BA del 14 = 2026-11-15T02:30Z: hoy civil 14,
     targetDay del pre-warm = 15. */
  const prewarmTime = Date.UTC(2026, 10, 15, 2, 30, 0);
  assert.equal(getZoneDayKey(prewarmTime), "2026-11-14");
  assert.equal(isDayKeyWithinAllowedWindow("2026-11-15", prewarmTime), true);
});

test("ventana configurable: pastDays/futureDays explicitos", () => {
  assert.equal(
    isDayKeyWithinAllowedWindow("2026-11-13", NOW, {
      pastDays: 2,
      futureDays: 2,
    }),
    true,
  );
  assert.equal(
    isDayKeyWithinAllowedWindow("2026-11-12", NOW, {
      pastDays: 2,
      futureDays: 2,
    }),
    false,
  );
});

test("ventana simetrica 0: solo el dia de hoy", () => {
  assert.equal(
    isDayKeyWithinAllowedWindow("2026-11-15", NOW, {
      pastDays: 0,
      futureDays: 0,
    }),
    true,
  );
  assert.equal(
    isDayKeyWithinAllowedWindow("2026-11-14", NOW, {
      pastDays: 0,
      futureDays: 0,
    }),
    false,
  );
});

test("resolveDayWindowFromEnv: defaults con env vacio o invalido", () => {
  assert.deepEqual(resolveDayWindowFromEnv({}), {
    pastDays: 1,
    futureDays: 2,
  });
  assert.deepEqual(
    resolveDayWindowFromEnv({
      CONTENT_DAY_WINDOW_PAST_DAYS: "no-es-numero",
      CONTENT_DAY_WINDOW_FUTURE_DAYS: "-3",
    }),
    { pastDays: 1, futureDays: 2 },
  );
});

test("resolveDayWindowFromEnv: valores explicitos para tests", () => {
  const widened = resolveDayWindowFromEnv({
    CONTENT_DAY_WINDOW_PAST_DAYS: "400",
    CONTENT_DAY_WINDOW_FUTURE_DAYS: "400",
  });

  assert.deepEqual(widened, { pastDays: 400, futureDays: 400 });

  /* Con la ventana ampliada, los dias fijos de los tests
     existentes (2026-11-12/13) siguen aceptados. */
  assert.equal(
    isDayKeyWithinAllowedWindow("2026-11-12", NOW, widened),
    true,
  );
});
