/**
 * Mocks compartidos para los tests de proyecciones de snapshot
 * de Bingo y Grid — SIN MongoDB real.
 *
 * Los statics de Mongoose se reemplazan por stubs que registran
 * cada consulta (filtro + proyeccion) y simulan el filtro del
 * servidor:
 *
 *   - Achievement.find de Bingo solo filtra importance > 70
 *     (Bingo filtra enabled/needsReview en Node y los
 *     diagnostica).
 *   - Achievement.find de Grid tambien exige enabled y
 *     no-needsReview en el servidor.
 *
 * buildPlayers({ includeDetails }) genera los documentos de
 * Player CON o SIN `achievements[].details`, para comparar la
 * forma "vieja" (con detalles) contra la forma que devuelve la
 * proyeccion nueva (sin detalles).
 */
import Player from "../../src/models/Player.js";
import Club from "../../src/models/Club.js";
import Competition from "../../src/models/Competition.js";
import Achievement from "../../src/models/Achievement.js";

export const CLUB_IDS = [
  "64a1c0ffee00000000000001",
  "64a1c0ffee00000000000002",
  "64a1c0ffee00000000000003",
  "64a1c0ffee00000000000004",
  "64a1c0ffee00000000000005",
  "64a1c0ffee00000000000006",
];

export const COMPETITION_IDS = [
  "64b1c0ffee00000000000001",
  "64b1c0ffee00000000000002",
  "64b1c0ffee00000000000003",
  "64b1c0ffee00000000000004",
];

export const PLAYER_IDS = Array.from(
  { length: 40 },
  (_, i) => `64d1c0ffee0000000000${String(i).padStart(4, "0")}`,
);

export const PLAYER_COUNT = PLAYER_IDS.length;

export const ACHIEVEMENT_IDS = {
  BALON: "64c1c0ffee00000000000001",
  FIFA: "64c1c0ffee00000000000002",
  UCL: "64c1c0ffee00000000000003",
  MUNDIAL: "64c1c0ffee00000000000004",
  PICHI: "64c1c0ffee00000000000005",
  RECORD: "64c1c0ffee00000000000006",
  REVIEW: "64c1c0ffee00000000000007",
  DISABLED: "64c1c0ffee00000000000008",
  LOW: "64c1c0ffee00000000000009",
};

function achievementDoc(id, name, shortName, category, importance, extra = {}) {
  return {
    _id: id,
    name,
    shortName,
    slug: `${shortName}-slug`,
    aliases: [],
    transfermarktNames: [],
    category,
    description: `Descripción de ${name}.`,
    importance,
    image: `${shortName}.png`,
    imageUrl: null,
    competitionId: null,
    relatedCompetitionIds: [],
    enabled: true,
    needsReview: false,
    ...extra,
  };
}

export const ACHIEVEMENT_CATALOG = [
  achievementDoc(ACHIEVEMENT_IDS.BALON, "Balón de Oro", "Balón de Oro", "individual_award", 99),
  achievementDoc(ACHIEVEMENT_IDS.FIFA, "Mejor Jugador FIFA", "The Best", "individual_award", 90, {
    transfermarktNames: ["The Best FIFA Men's Player"],
  }),
  achievementDoc(ACHIEVEMENT_IDS.UCL, "Champions League", "UCL", "team_title", 85, {
    aliases: ["Copa de Europa"],
    competitionId: COMPETITION_IDS[0],
  }),
  achievementDoc(ACHIEVEMENT_IDS.MUNDIAL, "Copa del Mundo", "Mundial", "team_title", 85),
  achievementDoc(ACHIEVEMENT_IDS.PICHI, "Pichichi", "Pichichi", "top_scorer", 80, {
    competitionId: COMPETITION_IDS[1],
  }),
  achievementDoc(ACHIEVEMENT_IDS.RECORD, "Máximo goleador histórico", "Goleador histórico", "individual_record", 80, {
    transfermarktNames: ["All-time top scorer"],
  }),
  achievementDoc(ACHIEVEMENT_IDS.REVIEW, "Logro en revisión", "Revisión", "team_title", 95, {
    needsReview: true,
  }),
  achievementDoc(ACHIEVEMENT_IDS.DISABLED, "Logro desactivado", "Desactivado", "team_title", 95, {
    enabled: false,
  }),
  achievementDoc(ACHIEVEMENT_IDS.LOW, "Logro menor", "Menor", "team_title", 60),
];

/* Lo que el filtro del servidor devuelve a cada generador. */
export const BINGO_SERVER_CATALOG = ACHIEVEMENT_CATALOG.filter(
  (achievement) => achievement.importance > 70,
);

export const GRID_SERVER_CATALOG = ACHIEVEMENT_CATALOG.filter(
  (achievement) =>
    achievement.enabled === true &&
    achievement.needsReview !== true &&
    achievement.importance > 70,
);

export const CLUB_DOCS = CLUB_IDS.map((id, index) => ({
  _id: id,
  name: `Club Completo ${index}`,
  shortName: `Club ${index}`,
  fullName: `Club Completo ${index}`,
  logoUrl: `logo-${index}.png`,
  logo: null,
  probability: 0.9,
}));

export const COMPETITION_DOCS = COMPETITION_IDS.map((id, index) => ({
  _id: id,
  name: `Competición ${index}`,
  shortName: `Comp ${index}`,
  fullName: `Competición Completa ${index}`,
  logoUrl: `comp-${index}.png`,
  logo: null,
  type: "league",
  scope: "international",
  probability: 0.9,
}));

/* =========================================================
   JUGADORES
   ========================================================= */

/* Detalles "grandes": 25 subdocumentos con sourceData Mixed,
   como los que traia la proyeccion anterior. */
export function buildAchievementDetails() {
  return Array.from({ length: 25 }, (_, k) => ({
    seasonId: `season-${k}`,
    seasonName: `Temporada ${2000 + k}`,
    seasonYear: 2000 + k,
    entityType: "club",
    clubId: CLUB_IDS[0],
    entityName: `Club Completo 0 (${k})`,
    transfermarktEntityId: `tm-${1000 + k}`,
    sourceData: { raw: "x".repeat(200), season: k },
  }));
}

export function achievementEntry(
  achievementId,
  {
    achievementName = null,
    sourceTitle = null,
    needsReview = false,
    includeDetails = false,
  } = {},
) {
  const entry = {
    achievementId,
    achievementName,
    sourceTitle,
    needsReview,
    count: 3,
  };

  if (includeDetails) {
    entry.details = buildAchievementDetails();
  }

  return entry;
}

/*
 * 40 jugadores equivalentes entre si (mismo club de carrera,
 * misma posicion, misma nacionalidad, mismas estadisticas).
 *
 *   0..29  -> Balón de Oro SOLO en needsReview.
 *   30     -> Balón de Oro por achievementName, sin id.
 *   31     -> Mejor Jugador FIFA por sourceTitle, sin id.
 *   32     -> id inexistente en el catalogo.
 *   33..39 -> sin logros.
 *
 * Todos: profileImage + popularity 9000 + currentClub salvo
 * los ultimos 2 (para el diagnostico de distribucion).
 */
export function buildPlayers({ includeDetails }) {
  const players = [];

  for (let i = 0; i < PLAYER_IDS.length; i++) {
    const entries = [];

    if (i <= 31) {
      for (const id of [
        ACHIEVEMENT_IDS.UCL,
        ACHIEVEMENT_IDS.MUNDIAL,
        ACHIEVEMENT_IDS.PICHI,
        ACHIEVEMENT_IDS.RECORD,
      ]) {
        const catalog = ACHIEVEMENT_CATALOG.find(
          (achievement) => achievement._id === id,
        );

        entries.push(
          achievementEntry(id, {
            achievementName: catalog.name,
            sourceTitle: catalog.transfermarktNames[0] || catalog.name,
            includeDetails,
          }),
        );
      }
    }

    if (i <= 29) {
      entries.push(
        achievementEntry(ACHIEVEMENT_IDS.BALON, {
          achievementName: "Balón de Oro",
          sourceTitle: "Ballon d'Or Winner",
          needsReview: true,
          includeDetails,
        }),
      );
    }

    if (i === 30) {
      entries.push(
        achievementEntry(null, {
          achievementName: "Balón de Oro",
          sourceTitle: "Ballon d'Or 2025",
          includeDetails,
        }),
      );
    }

    if (i === 31) {
      entries.push(
        achievementEntry(null, {
          achievementName: "",
          sourceTitle: "The Best FIFA Men's Player",
          includeDetails,
        }),
      );
    }

    if (i === 32) {
      entries.push(
        achievementEntry("64deadbeefdeadbeefdeadbe", {
          achievementName: "Logro desconocido",
          sourceTitle: "Unknown Trophy",
          includeDetails,
        }),
      );
    }

    players.push({
      _id: PLAYER_IDS[i],
      fullName: `Jugador Completo ${i}`,
      name: `Player ${i}`,
      shortName: `Jugador ${i}`,
      profileImage: `https://cdn.example/${i}.png`,
      popularity: 9000,
      clubs: [],
      currentClub:
        i < 38
          ? { clubId: CLUB_IDS[i % 3], leagueId: COMPETITION_IDS[0] }
          : undefined,
      careerHistory: CLUB_IDS.map((clubId) => ({
        clubId,
        leagueId: COMPETITION_IDS[0],
        competitionId: COMPETITION_IDS[1],
      })),
      clubStats: CLUB_IDS.map((clubId) => ({
        clubId,
        goals: 50,
        assists: 10,
        appearances: 100,
        matches: 100,
      })),
      competitionStats: [
        { competitionId: COMPETITION_IDS[0] },
        { competitionId: COMPETITION_IDS[1] },
      ],
      positions: ["DC"],
      position: "DC",
      nationalities: [
        { name: "Argentina", code: "ARG", flagImage: "flag-arg.png" },
      ],
      nationality: "Argentina",
      totals: { goals: 350, assists: 60, appearances: 600 },
      achievements: entries,
    });
  }

  return players;
}

/* =========================================================
   STUBS DE STATICS
   ========================================================= */

export function createRecord() {
  return {
    find: { Player: 0, Club: 0, Competition: 0, Achievement: 0 },
    selects: [],
    playerFilters: [],
    clubFilters: [],
    competitionFilters: [],
    achievementFilters: [],
  };
}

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

export function installSnapshotStubs(record, { includeDetails }) {
  const players = buildPlayers({ includeDetails });

  Player.find = (filter) => {
    record.find.Player += 1;
    record.playerFilters.push(filter);

    return fakeFindQuery(players, record);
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

/* =========================================================
   UTILIDADES
   ========================================================= */

/* Captura los logs de console SIN alterar el comportamiento. */
export function captureConsole() {
  const entries = [];
  const original = {
    log: console.log,
    warn: console.warn,
    error: console.error,
    info: console.info,
  };

  const record = (level) => (...args) => {
    entries.push({ level, label: args[0], fields: args[1] });
  };

  console.log = record("log");
  console.warn = record("warn");
  console.error = record("error");
  console.info = record("info");

  return {
    entries,
    restore() {
      Object.assign(console, original);
    },
  };
}

/* Math.random fijo para corridas deterministas (restaurado en
   finally). Con random fijo, weightedShuffle ordena por peso
   descendente y shuffle (Fisher-Yates) es determinista. */
export function withFixedRandom(run) {
  const originalRandom = Math.random;

  Math.random = () => 0.5;

  return Promise.resolve()
    .then(run)
    .finally(() => {
      Math.random = originalRandom;
    });
}

export function assertPerQueryMetrics(queries, expectedCounts) {
  for (const key of ["players", "clubs", "competitions", "achievements"]) {
    const metric = queries[key];

    if (!metric) {
      throw new Error(`metrica de ${key} ausente`);
    }

    if (typeof metric.durationMs !== "number" || metric.durationMs < 0) {
      throw new Error(`duracion invalida de ${key}`);
    }

    if (metric.count !== expectedCounts[key]) {
      throw new Error(
        `count de ${key}: esperado ${expectedCounts[key]}, real ${metric.count}`,
      );
    }
  }
}
