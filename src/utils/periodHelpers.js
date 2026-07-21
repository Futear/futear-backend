/**
 * Obtiene el número de semana ISO (semanas empiezan en lunes)
 * @param {Date} date
 * @returns {number} - Número de semana (1-53)
 */
export const getISOWeek = (date = new Date()) => {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + 4 - (d.getDay() || 7));
  const yearStart = new Date(d.getFullYear(), 0, 1);
  return Math.ceil(((d - yearStart) / 86400000 + 1) / 7);
};

/**
 * Obtiene el año de la semana ISO
 * @param {Date} date
 * @returns {number}
 */
export const getISOYear = (date = new Date()) => {
  const d = new Date(date);
  d.setDate(d.getDate() + 4 - (d.getDay() || 7));
  return d.getFullYear();
};

/**
 * Genera la clave de período semanal: "2026-W03"
 * @param {Date} date
 * @returns {string}
 */
export const getWeekKey = (date = new Date()) => {
  const year = getISOYear(date);
  const week = getISOWeek(date);
  return `${year}-W${String(week).padStart(2, "0")}`;
};

/**
 * Genera la clave de período mensual: "2026-01"
 * @param {Date} date
 * @returns {string}
 */
export const getMonthKey = (date = new Date()) => {
  const d = new Date(date);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  return `${year}-${month}`;
};

/**
 * Genera la clave de período anual: "2026"
 * @param {Date} date
 * @returns {string}
 */
export const getYearKey = (date = new Date()) => {
  return String(new Date(date).getFullYear());
};

/**
 * Obtiene la clave de período según el tipo
 * @param {"weekly" | "monthly" | "yearly"} periodType
 * @param {Date} date
 * @returns {string}
 */
export const getPeriodKey = (periodType, date = new Date()) => {
  switch (periodType) {
    case "weekly":
      return getWeekKey(date);
    case "monthly":
      return getMonthKey(date);
    case "yearly":
      return getYearKey(date);
    default:
      throw new Error(`Invalid period type: ${periodType}`);
  }
};

/**
 * Calcula TTL en segundos hasta el próximo cambio de período
 * @param {"weekly" | "monthly" | "yearly"} periodType
 * @returns {number} - Segundos hasta próximo período
 */
export const getTTLForPeriod = (periodType) => {
  const now = new Date();
  let nextPeriod;

  switch (periodType) {
    case "weekly": {
      // Próximo lunes a las 00:00
      nextPeriod = new Date(now);
      const daysUntilMonday = (8 - now.getDay()) % 7 || 7;
      nextPeriod.setDate(now.getDate() + daysUntilMonday);
      nextPeriod.setHours(0, 0, 0, 0);
      break;
    }
    case "monthly": {
      // Primer día del próximo mes a las 00:00
      nextPeriod = new Date(now.getFullYear(), now.getMonth() + 1, 1, 0, 0, 0);
      break;
    }
    case "yearly": {
      // Primer día del próximo año a las 00:00
      nextPeriod = new Date(now.getFullYear() + 1, 0, 1, 0, 0, 0);
      break;
    }
    default:
      throw new Error(`Invalid period type: ${periodType}`);
  }

  return Math.floor((nextPeriod - now) / 1000);
};

/**
 * Obtiene el período anterior según el tipo
 * @param {"weekly" | "monthly" | "yearly"} periodType
 * @param {Date} date
 * @returns {string}
 */
export const getPreviousPeriodKey = (periodType, date = new Date()) => {
  const d = new Date(date);

  switch (periodType) {
    case "weekly":
      d.setDate(d.getDate() - 7);
      return getWeekKey(d);
    case "monthly":
      d.setMonth(d.getMonth() - 1);
      return getMonthKey(d);
    case "yearly":
      d.setFullYear(d.getFullYear() - 1);
      return getYearKey(d);
    default:
      throw new Error(`Invalid period type: ${periodType}`);
  }
};

// utils/getSecondsUntilTomorrow.js

export function getSecondsUntilTomorrow() {
  const now = new Date();

  const tomorrow = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() + 1,
    0,
    0,
    0,
    0,
  );

  return Math.max(1, Math.floor((tomorrow.getTime() - now.getTime()) / 1000));
}
