import {
  loadSharedPlayerSnapshot,
  resetSharedPlayerSnapshotForTests,
} from "./playerSnapshot.js";
import Club from "../../../models/Club.js";
import Competition from "../../../models/Competition.js";
import Achievement from "../../../models/Achievement.js";

import { elapsedMs } from "../diagnostics/timing.js";
import { isAchievementsEnabled } from "../../../config/gameFeatures.js";

const GRID_SIZE = 3;

const MAX_VALID_PLAYERS_PER_CELL = 50;
const MIN_GRID_PLAYER_POPULARITY = 5500;

const MAX_GRID_ATTEMPTS = 50;
const MAX_COLUMN_ATTEMPTS = 12;

/* Limites explicitos del trabajo extra de seleccion:
   - Combos de columnas evaluados por cada seleccion de filas.
   - Maximo de entradas en los caches de interseccion
     (clave fila|columna) usados por el prefiltro y por
     buildCellData. */
const MAX_COLUMN_COMBOS_PER_ROWS = 6;
const MAX_CELL_CACHE_ENTRIES = 600;
const GRID_DATA_CACHE_TTL_MS = 5 * 60 * 1000;

const PRIORITY_CANDIDATE_RATIO = 0.35;
const MIN_PRIORITY_CANDIDATES = 36;
const MAX_PRIORITY_CANDIDATES = 100;

const MIXED_CANDIDATES_PER_TYPE = 60;
const MIXED_MAX_PER_TYPE = 2;

const CLUB_COMPETITION_PROBABILITY_WEIGHT = 0.9;
const PLAYER_COUNT_WEIGHT = 0.1;

const MIN_ACHIEVEMENT_IMPORTANCE = 70;

let sharedSnapshot = null;
let sharedSnapshotPromise = null;
let sharedSnapshotExpiresAt = 0;

/* =========================================================
   UTILIDADES GENERALES
========================================================= */

function normalizeId(value) {
  if (value == null) return "";

  if (typeof value === "object" && typeof value.toHexString === "function") {
    return value.toHexString().trim().toLowerCase();
  }

  if (typeof value === "object") {
    if (value._id != null && value._id !== value) {
      return normalizeId(value._id);
    }

    if (value.value != null && value.value !== value) {
      return normalizeId(value.value);
    }

    if (value.code != null) {
      return String(value.code).trim().toLowerCase();
    }

    if (value.name != null) {
      return String(value.name).trim().toLowerCase();
    }

    return "";
  }

  return String(value).trim().toLowerCase();
}

function unique(values) {
  return [...new Set(values.map(normalizeId).filter(Boolean))];
}

function shuffle(values) {
  const result = [...values];

  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }

  return result;
}

function getPopularity(player) {
  const value = Number(player?.popularity ?? 0);
  return Number.isFinite(value) ? value : 0;
}

function getProbability(entity) {
  const value = Number(entity?.probability ?? 0);

  return Number.isFinite(value) && value > 0 ? value : 0;
}

function normalizeEntity(entity, type) {
  if (!entity) return null;

  const id = normalizeId(entity._id);
  if (!id) return null;

  const name =
    (typeof entity.shortName === "string" && entity.shortName.trim()) ||
    entity.name ||
    entity.fullName ||
    "Unknown";

  return {
    _id: id,
    value: id,
    type,
    name,
    shortName: entity.shortName || name,
    logoUrl: entity.logoUrl || entity.logo || null,
    probability: getProbability(entity),
  };
}

function namedEntityId(type, value) {
  const normalized = normalizeId(value);
  return normalized ? `${type}:${normalized}` : "";
}

/* =========================================================
   POSICIONES
   Conserva los códigos originales: cm, dc, cb, etc.
========================================================= */

function getOriginalPositionValue(position) {
  if (typeof position === "string") {
    return position.trim();
  }

  if (!position || typeof position !== "object") {
    return "";
  }

  return String(
    position.code ??
      position.shortName ??
      position.value ??
      position.position ??
      position.name ??
      "",
  ).trim();
}

function buildPositionNamesIndex(players) {
  const index = new Map();

  for (const player of players) {
    for (const position of player.positions || []) {
      const value = getOriginalPositionValue(position);
      const id = namedEntityId("position", value);

      if (id && !index.has(id)) {
        index.set(id, value);
      }
    }
  }

  return index;
}

/* =========================================================
   NACIONALIDADES
   Solo se utiliza nationalities[0].
   Se conserva el objeto original para el frontend.
========================================================= */

function getPrimaryNationality(player) {
  if (!Array.isArray(player?.nationalities)) {
    return null;
  }

  return player.nationalities[0] ?? null;
}

function getOriginalNationalityKey(nationality) {
  if (typeof nationality === "string") {
    return nationality.trim();
  }

  if (!nationality || typeof nationality !== "object") {
    return "";
  }

  return String(
    nationality.code ??
      nationality.isoCode ??
      nationality.alpha3 ??
      nationality.alpha2 ??
      nationality.name ??
      nationality.shortName ??
      nationality.value ??
      "",
  ).trim();
}

function getOriginalNationalityName(nationality) {
  if (typeof nationality === "string") {
    return nationality.trim();
  }

  if (!nationality || typeof nationality !== "object") {
    return "";
  }

  return String(
    nationality.name ??
      nationality.shortName ??
      nationality.value ??
      nationality.code ??
      "",
  ).trim();
}

function buildNationalityIndex(players) {
  const index = new Map();

  for (const player of players) {
    const nationality = getPrimaryNationality(player);
    if (!nationality) continue;

    const key = getOriginalNationalityKey(nationality);
    const id = namedEntityId("nationality", key);

    if (!id || index.has(id)) continue;

    index.set(
      id,
      typeof nationality === "object" ? { ...nationality } : nationality,
    );
  }

  return index;
}

/* =========================================================
   CLUBES ELEGIBLES
========================================================= */

function getClubIds(player, clubsById) {
  const ids = [];

  if (Array.isArray(player.clubs)) {
    ids.push(...player.clubs);
  }

  if (player.currentClub?.clubId) {
    ids.push(player.currentClub.clubId);
  }

  for (const item of player.careerHistory || []) {
    if (item?.clubId) {
      ids.push(item.clubId);
    }
  }

  for (const stat of player.clubStats || []) {
    if (stat?.clubId) {
      ids.push(stat.clubId);
    }
  }

  return unique(ids).filter((id) => clubsById.has(id));
}

/* =========================================================
   COMPETICIONES ELEGIBLES
========================================================= */

function getCompetitionIds(player, competitionsById) {
  const ids = [];

  if (Array.isArray(player.leagues)) {
    ids.push(...player.leagues);
  }

  if (Array.isArray(player.competitions)) {
    ids.push(...player.competitions);
  }

  if (player.currentClub?.leagueId) {
    ids.push(player.currentClub.leagueId);
  }

  for (const item of player.careerHistory || []) {
    if (item?.leagueId) {
      ids.push(item.leagueId);
    }

    if (item?.competitionId) {
      ids.push(item.competitionId);
    }
  }

  for (const stat of player.competitionStats || []) {
    if (stat?.competitionId) {
      ids.push(stat.competitionId);
    }
  }

  return unique(ids).filter((id) => competitionsById.has(id));
}

/* =========================================================
   IDENTIFICADORES DE POSICIONES
========================================================= */

function getPositionIds(player) {
  return unique(
    (player.positions || []).map((position) =>
      namedEntityId("position", getOriginalPositionValue(position)),
    ),
  );
}

/* =========================================================
   IDENTIFICADORES DE NACIONALIDADES
   Exclusivamente la primera nacionalidad.
========================================================= */

function getNationalityIds(player) {
  const nationality = getPrimaryNationality(player);
  if (!nationality) return [];

  const id = namedEntityId(
    "nationality",
    getOriginalNationalityKey(nationality),
  );

  return id ? [id] : [];
}

/* =========================================================
   ESTADÍSTICAS POR CLUB
========================================================= */

function getClubStatsIds(player, clubsById) {
  const ids = [];

  for (const stat of player.clubStats || []) {
    if (!stat?.clubId) continue;

    const clubId = normalizeId(stat.clubId);

    if (!clubId || !clubsById.has(clubId)) continue;

    const goals = Number(stat.goals || 0);
    const assists = Number(stat.assists || 0);
    const appearances = Number(stat.appearances || 0);

    const addStat = (statType, threshold) => {
      ids.push(`clubstat:${clubId}:${statType}:${threshold}`);
    };

    if (goals >= 10) addStat("goals", 10);
    if (goals >= 25) addStat("goals", 25);
    if (goals >= 50) addStat("goals", 50);

    if (assists >= 10) addStat("assists", 10);
    if (assists >= 25) addStat("assists", 25);

    if (appearances >= 50) addStat("apps", 50);
    if (appearances >= 100) addStat("apps", 100);
    if (appearances >= 200) addStat("apps", 200);
  }

  return unique(ids);
}

/* =========================================================
   LOGROS / TÍTULOS
========================================================= */

function getAchievementImportance(achievement) {
  const importance = Number(achievement?.importance);

  return Number.isFinite(importance) ? importance : 0;
}

function isEligibleAchievement(achievement) {
  /* Game feature OFF (default): el catalogo de logros se
     considera vacio -> achievementsById / achievementNameIndex
     sin entradas -> getAchievementIds y entityForMixed no
     producen entidades achievement. Los jugadores NO se filtran
     por logros: solo se excluyen los CRITERIOS achievement.
     Ver src/config/gameFeatures.js. */
  if (!isAchievementsEnabled()) return false;
  if (!achievement?._id) return false;
  if (achievement.enabled !== true) return false;
  if (achievement.needsReview === true) return false;

  return getAchievementImportance(achievement) > MIN_ACHIEVEMENT_IMPORTANCE;
}

function getAchievementNames(achievement) {
  const values = [
    achievement?.name,
    achievement?.shortName,
    ...(Array.isArray(achievement?.aliases) ? achievement.aliases : []),
    ...(Array.isArray(achievement?.transfermarktNames)
      ? achievement.transfermarktNames
      : []),
  ];

  return [
    ...new Set(
      values
        .filter((value) => typeof value === "string")
        .map((value) => value.trim())
        .filter(Boolean),
    ),
  ];
}

function buildAchievementNameIndex(achievementsById) {
  const index = new Map();

  for (const achievement of achievementsById.values()) {
    for (const name of getAchievementNames(achievement)) {
      const normalizedName = normalizeId(name);
      if (!normalizedName) continue;

      let ids = index.get(normalizedName);

      if (!ids) {
        ids = new Set();
        index.set(normalizedName, ids);
      }

      ids.add(normalizeId(achievement._id));
    }
  }

  return index;
}

function getAchievementAssociationNames(association) {
  if (typeof association === "string") {
    return [association.trim()].filter(Boolean);
  }

  if (!association || typeof association !== "object") {
    return [];
  }

  const values = [
    association.achievementName,
    association.sourceTitle,
    association.title,
    association.name,
    association.shortName,
  ];

  return [
    ...new Set(
      values
        .filter((value) => typeof value === "string")
        .map((value) => value.trim())
        .filter(Boolean),
    ),
  ];
}

function getAchievementIds(player, snapshot) {
  const { achievementsById, achievementNameIndex } = snapshot;
  const ids = [];

  for (const association of player.achievements || []) {
    if (
      association &&
      typeof association === "object" &&
      association.needsReview === true
    ) {
      continue;
    }

    const possibleIds = [];

    if (typeof association === "string") {
      possibleIds.push(normalizeId(association));
    } else if (association && typeof association === "object") {
      possibleIds.push(
        normalizeId(association.achievementId),
        normalizeId(association.achievement?._id),
      );

      const directId = normalizeId(association._id);

      if (directId && achievementsById.has(directId)) {
        possibleIds.push(directId);
      }
    }

    for (const possibleId of possibleIds) {
      if (possibleId && achievementsById.has(possibleId)) {
        ids.push(possibleId);
      }
    }

    for (const name of getAchievementAssociationNames(association)) {
      const matchingIds = achievementNameIndex.get(normalizeId(name));

      if (matchingIds) {
        ids.push(...matchingIds);
      }
    }
  }

  return unique(ids).filter((id) => achievementsById.has(id));
}

/* =========================================================
   MODO DEL GRID
========================================================= */

function getGridMode(gameType) {
  if (gameType === "grid-clubs") return "clubs";
  if (gameType === "grid-leagues") return "competitions";

  return "mixed";
}

function getPlayerEntityIds(player, mode, snapshot) {
  const { clubsById, competitionsById } = snapshot;

  if (mode === "clubs") {
    return getClubIds(player, clubsById);
  }

  if (mode === "competitions") {
    return getCompetitionIds(player, competitionsById);
  }

  return unique([
    ...getClubIds(player, clubsById),
    ...getCompetitionIds(player, competitionsById),
    ...getPositionIds(player),
    ...getNationalityIds(player),
    ...getClubStatsIds(player, clubsById),
    ...getAchievementIds(player, snapshot),
  ]);
}

/* =========================================================
   PLAYER PARA EL CONTENT
========================================================= */

function playerForContent(player) {
  return {
    _id: normalizeId(player._id),
    fullName: player.fullName || player.name || "",
    shortName: player.shortName || player.fullName || player.name || "",
    profileImage: player.profileImage || null,
    popularity: getPopularity(player),
  };
}

/* =========================================================
   ENTIDADES DEL GRID MIXTO
========================================================= */

const STAT_LABELS = {
  goals: "Goles",
  assists: "Asistencias",
  apps: "Partidos",
};

function entityForMixed(id, snapshot) {
  const {
    clubsById,
    competitionsById,
    achievementsById,
    positionNamesById,
    nationalityDataById,
  } = snapshot;

  if (clubsById.has(id)) {
    return normalizeEntity(clubsById.get(id), "club");
  }

  if (competitionsById.has(id)) {
    return normalizeEntity(competitionsById.get(id), "competition");
  }

  if (achievementsById.has(id)) {
    const achievement = achievementsById.get(id);

    const name =
      (typeof achievement.shortName === "string" &&
        achievement.shortName.trim()) ||
      achievement.name ||
      "Logro";

    return {
      _id: id,
      value: id,
      type: "achievement",
      name,
      shortName: name,
      logoUrl: achievement.image || achievement.imageUrl || null,
      image: achievement.image || achievement.imageUrl || null,
      category: achievement.category || null,
      importance: getAchievementImportance(achievement),
      competitionId: normalizeId(achievement.competitionId) || null,
    };
  }

  if (id.startsWith("position:")) {
    const originalValue = positionNamesById.get(id);

    return {
      _id: id,
      value: id,
      type: "position",
      name: originalValue || id.slice("position:".length),
      code: originalValue || id.slice("position:".length),
      logoUrl: null,
    };
  }

  if (id.startsWith("nationality:")) {
    const originalNationality = nationalityDataById.get(id);

    if (typeof originalNationality === "string") {
      return {
        _id: id,
        value: id,
        type: "nationality",
        name: originalNationality,
        nationality: originalNationality,
        logoUrl: null,
      };
    }

    if (originalNationality && typeof originalNationality === "object") {
      const name =
        getOriginalNationalityName(originalNationality) ||
        id.slice("nationality:".length);

      return {
        ...originalNationality,
        _id: id,
        value: id,
        type: "nationality",
        name,
        nationality: { ...originalNationality },
        code:
          originalNationality.code ??
          originalNationality.isoCode ??
          originalNationality.alpha3 ??
          originalNationality.alpha2 ??
          null,
        logoUrl: null,
      };
    }

    return {
      _id: id,
      value: id,
      type: "nationality",
      name: id.slice("nationality:".length),
      logoUrl: null,
    };
  }

  if (id.startsWith("clubstat:")) {
    const parts = id.split(":");

    if (parts.length === 4) {
      const [, clubId, statType, threshold] = parts;
      const club = clubsById.get(clubId);

      if (!club) return null;

      const clubName = club.shortName || club.name || club.fullName || "Club";

      return {
        _id: id,
        value: id,
        type: "clubStat",
        clubId,
        clubName,
        statType,
        threshold: Number(threshold),
        name: `${STAT_LABELS[statType] || statType} ${threshold}+`,
        logoUrl: club.logoUrl || club.logo || null,
      };
    }
  }

  return null;
}

/* =========================================================
   INSTRUMENTACIÓN POR CONSULTA
========================================================= */

/**
 * Mide UNA consulta del snapshot sin agregar consultas ni
 * serializar documentos:
 *
 * - El timer arranca cuando la consulta se CREA (las cuatro
 *   se crean de forma síncrona y siguen concurrentes dentro
 *   del Promise.all).
 * - La duración se cierra cuando ESA consulta resuelve, no
 *   cuando resuelve el lote completo.
 * - Solo se registran duración y cantidad de documentos.
 *
 * El registro pertenece a una carga fresca; los cache hits
 * de memoria jamás lo tocan.
 */
function measureSnapshotQuery(queries, key, runQuery) {
  const startedAt = performance.now();

  return runQuery().then((docs) => {
    queries[key] = {
      durationMs: elapsedMs(startedAt),
      count: Array.isArray(docs) ? docs.length : 0,
    };

    return docs;
  });
}

/* =========================================================
   SNAPSHOT COMPARTIDO Y CACHÉ

   IMPORTANTE:
   No se filtran jugadores por popularidad mínima aquí.
   Se incluyen todos los jugadores y se aplica el umbral
   individualmente a cada cuadrante al validar la grilla.
========================================================= */

async function loadSharedSnapshot() {
  const now = Date.now();

  if (sharedSnapshot && now < sharedSnapshotExpiresAt) {
    return {
      snapshot: sharedSnapshot,
      cacheHit: true,
      queryDurationMs: 0,
    };
  }

  if (sharedSnapshotPromise) {
    const snapshot = await sharedSnapshotPromise;

    return {
      snapshot,
      cacheHit: true,
      queryDurationMs: 0,
    };
  }

  const queryStartedAt = Date.now();

  const pendingSnapshot = (async () => {
    /* Métricas individuales de las 4 consultas del snapshot
       (solo se registran en la carga fresca; los cache hits
       de memoria no pasan por acá). */
    const queries = {};
    const loadStartedAt = performance.now();

    const [rawPlayers, rawClubs, rawCompetitions, rawAchievements] =
      await Promise.all([
        // No establecer popularity mínima en esta consulta.
        // Los jugadores menos populares también son respuestas válidas.
        /* S-O1: la consulta de jugadores es COMPARTIDA con
           Bingo (una sola ejecucion por generacion fria).
           Mismo filtro ({}) y proyeccion union: Grid
           conserva TODOS sus jugadores y campos; los 4
           campos extra son rutas que solo leia Bingo. */
        loadSharedPlayerSnapshot().then((sharedResult) => {
          queries.players =
            sharedResult.query ??
            {
              durationMs: 0,
              count: (sharedResult.players || []).length,
            };

          queries.players.source = sharedResult.status;

          return sharedResult.players;
        }),

        measureSnapshotQuery(queries, "clubs", () =>
          Club.find({
            probability: { $gt: 0 },
          })
            .select("_id name shortName fullName logoUrl logo probability")
            .lean(),
        ),

        measureSnapshotQuery(queries, "competitions", () =>
          Competition.find({
            probability: { $gt: 0 },
          })
            .select(
              "_id name shortName fullName logoUrl logo type scope probability",
            )
            .lean(),
        ),

        measureSnapshotQuery(queries, "achievements", () =>
          Achievement.find({
            enabled: true,
            needsReview: { $ne: true },
            importance: { $gt: MIN_ACHIEVEMENT_IMPORTANCE },
          })
            .select(
              [
                "_id",
                "name",
                "shortName",
                "slug",
                "category",
                "image",
                "imageUrl",
                "competitionId",
                "relatedCompetitionIds",
                "enabled",
                "needsReview",
                "importance",
                "aliases",
                "transfermarktNames",
              ].join(" "),
            )
            .lean(),
        ),
      ]);

    // Todos los jugadores se conservan, incluidos los de popularity < 5500.
    // Se ordenan para priorizar a los más conocidos en las respuestas.
    const players = (rawPlayers || [])
      .filter((player) => player?._id)
      .sort((a, b) => getPopularity(b) - getPopularity(a));

    const clubsById = new Map(
      (rawClubs || [])
        .filter((club) => getProbability(club) > 0)
        .map((club) => [normalizeId(club._id), club]),
    );

    const competitionsById = new Map(
      (rawCompetitions || [])
        .filter((competition) => getProbability(competition) > 0)
        .map((competition) => [normalizeId(competition._id), competition]),
    );

    const achievementsById = new Map(
      (rawAchievements || [])
        .filter(isEligibleAchievement)
        .map((achievement) => [normalizeId(achievement._id), achievement]),
    );

    const positionNamesById = buildPositionNamesIndex(players);
    const nationalityDataById = buildNationalityIndex(players);
    const achievementNameIndex = buildAchievementNameIndex(achievementsById);

    console.info("[Grid] Snapshot cargado", {
      cacheHit: false,

      /* Duracion de las 4 consultas de carga (solo en la
         carga fresca; los cache hits de memoria reportan 0). */
      loadDurationMs: elapsedMs(loadStartedAt),

      /* Metricas por consulta: coleccion, duracion y cantidad
         de documentos recuperados. Solo en carga fresca. */
      queries,
    });

    return {
      players,
      clubsById,
      competitionsById,
      achievementsById,
      achievementNameIndex,
      positionNamesById,
      nationalityDataById,
      modeData: new Map(),
    };
  })();

  sharedSnapshotPromise = pendingSnapshot;

  try {
    const snapshot = await pendingSnapshot;

    sharedSnapshot = snapshot;
    sharedSnapshotExpiresAt = Date.now() + GRID_DATA_CACHE_TTL_MS;

    return {
      snapshot,
      cacheHit: false,
      queryDurationMs: Date.now() - queryStartedAt,
    };
  } catch (error) {
    sharedSnapshot = null;
    sharedSnapshotExpiresAt = 0;
    throw error;
  } finally {
    if (sharedSnapshotPromise === pendingSnapshot) {
      sharedSnapshotPromise = null;
    }
  }
}

/* =========================================================
   ÍNDICE INVERSO: ENTIDAD -> JUGADORES
========================================================= */

function buildEntityPlayersIndex(players, playerEntityIds) {
  const index = new Map();

  for (const player of players) {
    const playerId = normalizeId(player._id);
    if (!playerId) continue;

    const entityIds = playerEntityIds.get(playerId) || [];

    for (const entityId of entityIds) {
      let entry = index.get(entityId);

      if (!entry) {
        entry = {
          players: [],
          playerIds: new Set(),
        };

        index.set(entityId, entry);
      }

      if (entry.playerIds.has(playerId)) continue;

      entry.players.push(player);
      entry.playerIds.add(playerId);
    }
  }

  // Las listas quedan ordenadas por popularidad descendente.
  for (const entry of index.values()) {
    entry.players.sort((a, b) => getPopularity(b) - getPopularity(a));
  }

  return index;
}

/* =========================================================
   PRIORIDAD DE ENTIDADES

   Clubes y competiciones:
   - 90 % probability.
   - 10 % cantidad de jugadores asociados.
========================================================= */

function rankEntities(entities, mode) {
  if (!entities.length) return entities;

  const maxPlayerCount = Math.max(
    1,
    ...entities.map((entity) => Number(entity.playerCount) || 0),
  );

  const maxProbability = Math.max(
    1,
    ...entities.map((entity) => getProbability(entity)),
  );

  const ranked = entities.map((entity) => {
    const playerCount = Number(entity.playerCount) || 0;
    const playerCountScore = playerCount / maxPlayerCount;
    const probability = getProbability(entity);

    const hasProbabilityPriority =
      mode === "clubs" ||
      mode === "competitions" ||
      entity.type === "club" ||
      entity.type === "competition";

    if (!hasProbabilityPriority) {
      return {
        ...entity,
        selectionScore: playerCountScore,
      };
    }

    const probabilityScore = probability / maxProbability;

    return {
      ...entity,
      selectionScore:
        probabilityScore * CLUB_COMPETITION_PROBABILITY_WEIGHT +
        playerCountScore * PLAYER_COUNT_WEIGHT,
    };
  });

  ranked.sort((a, b) => {
    const scoreDifference = b.selectionScore - a.selectionScore;

    if (scoreDifference !== 0) return scoreDifference;

    return (b.playerCount || 0) - (a.playerCount || 0);
  });

  return ranked;
}

/* =========================================================
   POOL DE ENTIDADES

   Una entidad necesita al menos tres jugadores asociados:
   uno potencialmente distinto para cada celda de su fila
   o columna. La solución definitiva se valida más adelante.
========================================================= */

function buildEntityPool(entityPlayersIndex, mode, snapshot) {
  const entities = [];

  for (const [id, entry] of entityPlayersIndex) {
    if (entry.players.length < GRID_SIZE) continue;

    let entity = null;

    if (mode === "clubs") {
      entity = normalizeEntity(snapshot.clubsById.get(id), "club");
    } else if (mode === "competitions") {
      entity = normalizeEntity(
        snapshot.competitionsById.get(id),
        "competition",
      );
    } else {
      entity = entityForMixed(id, snapshot);
    }

    if (!entity) continue;

    entities.push({
      ...entity,
      playerCount: entry.players.length,
    });
  }

  return rankEntities(entities, mode);
}

/* =========================================================
   SELECCIÓN DE CANDIDATOS PRIORITARIOS
========================================================= */

function getPriorityCandidates(entities, mode) {
  if (mode !== "mixed") {
    const candidateCount = Math.min(
      entities.length,
      MAX_PRIORITY_CANDIDATES,
      Math.max(
        MIN_PRIORITY_CANDIDATES,
        Math.ceil(entities.length * PRIORITY_CANDIDATE_RATIO),
      ),
    );

    return entities.slice(0, candidateCount);
  }

  const entitiesByType = new Map();

  for (const entity of entities) {
    let group = entitiesByType.get(entity.type);

    if (!group) {
      group = [];
      entitiesByType.set(entity.type, group);
    }

    group.push(entity);
  }

  const selected = [];

  for (const group of entitiesByType.values()) {
    const rankedGroup = [...group].sort((a, b) => {
      const scoreDifference = (b.selectionScore || 0) - (a.selectionScore || 0);

      if (scoreDifference !== 0) return scoreDifference;

      return (b.playerCount || 0) - (a.playerCount || 0);
    });

    selected.push(...rankedGroup.slice(0, MIXED_CANDIDATES_PER_TYPE));
  }

  return selected;
}

/* =========================================================
   CONSTRUIR Y CACHEAR LOS DATOS DE UN MODO
========================================================= */

function getModeData(snapshot, mode) {
  const cached = snapshot.modeData.get(mode);

  if (cached) {
    return {
      ...cached,
      indexDurationMs: 0,
      modeCacheHit: true,
    };
  }

  const indexStartedAt = Date.now();
  const playerEntityIds = new Map();

  for (const player of snapshot.players) {
    playerEntityIds.set(
      normalizeId(player._id),
      getPlayerEntityIds(player, mode, snapshot),
    );
  }

  const entityPlayersIndex = buildEntityPlayersIndex(
    snapshot.players,
    playerEntityIds,
  );

  const entities = buildEntityPool(entityPlayersIndex, mode, snapshot);

  const candidates = getPriorityCandidates(entities, mode);

  const modeData = {
    entities,
    candidates,
    entityPlayersIndex,
  };

  snapshot.modeData.set(mode, modeData);

  return {
    ...modeData,
    indexDurationMs: Date.now() - indexStartedAt,
    modeCacheHit: false,
  };
}

/* =========================================================
   POPULARIDAD MAXIMA DE UNA CELDA (PREFILTRO)

   Recorre la interseccion una sola vez sin ordenar ni
   deduplicar: el maximo de la interseccion coincide con el
   primer elemento de la lista rankeada (orden descendente),
   por lo que sirve para descartar anticipadamente columnas
   que no cruzan las tres filas o que no alcanzan
   MIN_GRID_PLAYER_POPULARITY en alguna celda.

   El resultado se cachea por (fila|columna) con un limite
   explicito de entradas; es valido durante toda la busqueda
   porque solo depende de los datos, no del intento.
========================================================= */

function getCellTopPopularity(row, col, entityPlayersIndex, cache) {
  const key = `${normalizeId(row.value)}|${normalizeId(col.value)}`;

  if (cache.has(key)) {
    return cache.get(key);
  }

  const rowEntry = entityPlayersIndex.get(normalizeId(row.value));

  const colEntry = entityPlayersIndex.get(normalizeId(col.value));

  let top = null;

  if (rowEntry && colEntry) {
    const smaller =
      rowEntry.players.length <= colEntry.players.length ? rowEntry : colEntry;

    const other = smaller === rowEntry ? colEntry : rowEntry;

    for (const player of smaller.players) {
      if (other.playerIds.has(normalizeId(player._id))) {
        const popularity = getPopularity(player);

        if (top === null || popularity > top) {
          top = popularity;
        }
      }
    }
  }

  if (cache.size < MAX_CELL_CACHE_ENTRIES) {
    cache.set(key, top);
  }

  return top;
}

/* =========================================================
   JUGADORES COMPARTIDOS POR UNA CELDA
========================================================= */

function getCellCandidates(row, col, entityPlayersIndex) {
  const rowEntry = entityPlayersIndex.get(normalizeId(row.value));

  const colEntry = entityPlayersIndex.get(normalizeId(col.value));

  if (!rowEntry || !colEntry) return [];

  const smaller =
    rowEntry.players.length <= colEntry.players.length ? rowEntry : colEntry;

  const other = smaller === rowEntry ? colEntry : rowEntry;

  return smaller.players.filter((player) =>
    other.playerIds.has(normalizeId(player._id)),
  );
}

/* =========================================================
   LÍMITES DE CATEGORÍAS PARA GRID MIXTO
========================================================= */

function canAddEntityWithTypeLimit(entity, selectedEntities) {
  const count = selectedEntities.filter(
    (selected) => selected.type === entity.type,
  ).length;

  return count < MIXED_MAX_PER_TYPE;
}

function selectRows(entities, mode) {
  const shuffled = shuffle(entities);

  if (mode !== "mixed") {
    return shuffled.slice(0, GRID_SIZE);
  }

  const selected = [];

  for (const entity of shuffled) {
    if (!canAddEntityWithTypeLimit(entity, selected)) {
      continue;
    }

    selected.push(entity);

    if (selected.length === GRID_SIZE) {
      return selected;
    }
  }

  return selected.length === GRID_SIZE ? selected : null;
}

function selectColumns(compatibleCols, rows, mode) {
  if (mode !== "mixed") {
    const shuffled = shuffle(compatibleCols);
    const selected = shuffled.slice(0, GRID_SIZE);

    return selected.length === GRID_SIZE ? selected : null;
  }

  for (let attempt = 0; attempt < MAX_COLUMN_ATTEMPTS; attempt++) {
    const shuffled = shuffle(compatibleCols);
    const selected = [];
    const selectedAll = [...rows];

    for (const entity of shuffled) {
      const entityId = normalizeId(entity.value);

      if (
        selectedAll.some((existing) => normalizeId(existing.value) === entityId)
      ) {
        continue;
      }

      if (!canAddEntityWithTypeLimit(entity, selectedAll)) {
        continue;
      }

      selected.push(entity);
      selectedAll.push(entity);

      if (selected.length === GRID_SIZE) {
        return selected;
      }
    }
  }

  return null;
}

/* =========================================================
   CANDIDATOS FINALES POR CELDA

   Se aplica a los tres grids:
   - No se filtran respuestas por popularity.
   - Se eliminan IDs duplicados.
   - Se ordenan por popularity descendente.
   - Se conservan como máximo 50 jugadores.
========================================================= */

function getRankedCellCandidates(row, col, entityPlayersIndex) {
  const candidates = getCellCandidates(row, col, entityPlayersIndex);

  const playersById = new Map();

  for (const player of candidates) {
    const playerId = normalizeId(player._id);
    if (!playerId) continue;

    if (!playersById.has(playerId)) {
      playersById.set(playerId, player);
    }
  }

  return [...playersById.values()]
    .sort((a, b) => getPopularity(b) - getPopularity(a))
    .slice(0, MAX_VALID_PLAYERS_PER_CELL);
}

/* =========================================================
   VALIDACIÓN DE POPULARIDAD POR CUADRANTE

   El jugador más popular de CADA cuadrante debe alcanzar
   el umbral. Los demás jugadores pueden tener cualquier
   popularidad y siguen siendo respuestas válidas.
========================================================= */

function isValidCellPopularity(candidates) {
  if (!Array.isArray(candidates) || candidates.length === 0) {
    return false;
  }

  // La lista ya está ordenada de mayor a menor.
  return getPopularity(candidates[0]) >= MIN_GRID_PLAYER_POPULARITY;
}

/* =========================================================
   SOLUCIÓN CON NUEVE JUGADORES DISTINTOS

   Se comprueba sobre las listas definitivas que recibe
   el frontend, después del límite de 50 jugadores.
========================================================= */

function hasDistinctSolution(cells) {
  if (cells.length !== GRID_SIZE * GRID_SIZE) {
    return false;
  }

  if (cells.some((cell) => !cell.validPlayers.length)) {
    return false;
  }

  const ordered = cells
    .map((cell, index) => ({
      index,
      candidates: cell.validPlayers,
    }))
    .sort((a, b) => a.candidates.length - b.candidates.length);

  // playerId -> índice de la celda asignada.
  const playerToCell = new Map();

  function assign(cellIndex, visitedPlayers) {
    const candidates = ordered[cellIndex].candidates;

    for (const playerId of candidates) {
      if (visitedPlayers.has(playerId)) continue;

      visitedPlayers.add(playerId);

      const previousCell = playerToCell.get(playerId);

      if (previousCell === undefined || assign(previousCell, visitedPlayers)) {
        playerToCell.set(playerId, cellIndex);
        return true;
      }
    }

    return false;
  }

  for (let i = 0; i < ordered.length; i++) {
    if (!assign(i, new Set())) {
      return false;
    }
  }

  return playerToCell.size === GRID_SIZE * GRID_SIZE;
}

/* =========================================================
   CONSTRUIR LAS NUEVE CELDAS

   Una grilla solo se acepta si:
   1. Las nueve celdas tienen jugadores.
   2. El más popular de cada celda tiene popularity >= 5500
      (MIN_GRID_PLAYER_POPULARITY).
   3. Las listas no tienen IDs duplicados.
   4. Las listas están ordenadas por popularidad.
   5. Cada lista contiene como máximo 50 jugadores.
   6. Existe una solución con nueve jugadores distintos.
========================================================= */

function buildCellData(rows, cols, entityPlayersIndex, rankedCache) {
  const allCells = [];
  const validPlayers = {};

  for (let row = 0; row < GRID_SIZE; row++) {
    for (let col = 0; col < GRID_SIZE; col++) {
      /* Reutiliza la interseccion ya rankeada para esta
         pareja fila|columna en vez de recalcularla. */
      const cacheKey = `${normalizeId(rows[row].value)}|${normalizeId(cols[col].value)}`;
      let candidates = rankedCache.get(cacheKey);

      if (candidates === undefined) {
        candidates = getRankedCellCandidates(
          rows[row],
          cols[col],
          entityPlayersIndex,
        );

        if (rankedCache.size < MAX_CELL_CACHE_ENTRIES) {
          rankedCache.set(cacheKey, candidates);
        }
      }

      // Ningún cuadrante puede quedar vacío.
      if (!candidates.length) {
        return null;
      }

      // Cada cuadrante debe tener al menos una respuesta conocida.
      // No se descartan los candidatos menos populares.
      if (!isValidCellPopularity(candidates)) {
        return null;
      }

      const key = `${row}-${col}`;

      allCells.push({
        key,
        validPlayers: candidates.map((player) => normalizeId(player._id)),
      });

      validPlayers[key] = candidates.map(playerForContent);
    }
  }

  // Se valida usando exactamente las listas enviadas al frontend.
  if (!hasDistinctSolution(allCells)) {
    return null;
  }

  return validPlayers;
}

/* =========================================================
   CONTENT BASE
========================================================= */

function createSeed(context, scopeId, gameType) {
  return `${context}-${scopeId || "global"}-${gameType}-${Date.now()}`;
}

function createBaseContent({ context, scopeId, gameType, payload }) {
  return {
    type: "generated",
    gameType,
    context,
    scopeId: scopeId || null,
    generatedAt: Date.now(),
    seed: createSeed(context, scopeId, gameType),
    payload,
  };
}

/* =========================================================
   GENERADOR PRINCIPAL
========================================================= */

async function generateGridContent({ context, scopeId, gameType }) {
  const generationStartedAt = Date.now();

  if (context !== "global") {
    return createBaseContent({
      context,
      scopeId,
      gameType,
      payload: {},
    });
  }

  const mode = getGridMode(gameType);

  const { snapshot, cacheHit, queryDurationMs } = await loadSharedSnapshot();

  const {
    entities,
    candidates,
    entityPlayersIndex,
    indexDurationMs,
    modeCacheHit,
  } = getModeData(snapshot, mode);

  console.log("[Grid] Datos disponibles", {
    gameType,
    mode,
    totalPlayers: snapshot.players.length,
    minPopularityPerCell: MIN_GRID_PLAYER_POPULARITY,
    clubs: snapshot.clubsById.size,
    competitions: snapshot.competitionsById.size,
    achievements: snapshot.achievementsById.size,
    entities: entities.length,
    priorityCandidates: candidates.length,
    cacheHit,
    modeCacheHit,
    queryDurationMs,
    indexDurationMs,
  });

  if (candidates.length < GRID_SIZE * 2) {
    throw new Error(
      `[Grid] No hay suficientes entidades prioritarias para ${gameType}. ` +
        `Modo: ${mode}. Entidades: ${entities.length}. ` +
        `Candidatas: ${candidates.length}.`,
    );
  }

  const searchStartedAt = Date.now();

  /* Caches de interseccion fila|columna: compartidos entre
     los intentos y los combos de columnas (ambos con limite
     explicito de entradas). */
  const topPopularityCache = new Map();
  const rankedCellCache = new Map();

  for (let attempt = 0; attempt < MAX_GRID_ATTEMPTS; attempt++) {
    const rows = selectRows(candidates, mode);

    if (!rows || rows.length !== GRID_SIZE) {
      continue;
    }

    const rowIds = new Set(rows.map((entity) => normalizeId(entity.value)));

    /* Prefiltro de columnas: solo se conservan las que
       cruzan las tres filas Y alcanzan el umbral de
       popularidad en las tres celdas. Una columna que no
       cumple esto haria fallar buildCellData igual, asi que
       se descarta antes de evaluar combos. */
    const viableCols = [];

    for (const col of candidates) {
      const colId = normalizeId(col.value);

      if (rowIds.has(colId)) continue;

      let viable = true;

      for (const row of rows) {
        const top = getCellTopPopularity(
          row,
          col,
          entityPlayersIndex,
          topPopularityCache,
        );

        if (top === null || top < MIN_GRID_PLAYER_POPULARITY) {
          viable = false;
          break;
        }
      }

      if (viable) {
        viableCols.push(col);
      }
    }

    if (viableCols.length < GRID_SIZE) {
      continue;
    }

    /* Varias combinaciones de columnas por seleccion de filas:
       una fila valida no se descarta por un solo combo
       fallido (p. ej. sin solucion con nueve jugadores
       distintos). El trabajo extra esta limitado por
       MAX_COLUMN_COMBOS_PER_ROWS. */
    let cols = null;
    let validPlayers = null;

    for (
      let combo = 0;
      combo < MAX_COLUMN_COMBOS_PER_ROWS && !validPlayers;
      combo++
    ) {
      const comboCols = selectColumns(viableCols, rows, mode);

      if (!comboCols || comboCols.length !== GRID_SIZE) {
        break;
      }

      // Verificación defensiva del límite de tipos en mixto.
      if (mode === "mixed") {
        const typeCounts = new Map();

        for (const entity of [...rows, ...comboCols]) {
          typeCounts.set(entity.type, (typeCounts.get(entity.type) || 0) + 1);
        }

        const exceedsTypeLimit = [...typeCounts.values()].some(
          (count) => count > MIXED_MAX_PER_TYPE,
        );

        if (exceedsTypeLimit) {
          continue;
        }
      }

      // Comprueba popularidad por celda y solución sin repetir
      // jugadores (reutiliza intersecciones cacheadas).
      const comboPlayers = buildCellData(
        rows,
        comboCols,
        entityPlayersIndex,
        rankedCellCache,
      );

      if (comboPlayers) {
        cols = comboCols;
        validPlayers = comboPlayers;
      }
    }

    if (!cols || !validPlayers) {
      continue;
    }

    const searchDurationMs = Date.now() - searchStartedAt;
    const totalDurationMs = Date.now() - generationStartedAt;

    const mixedTypeCounts = {};

    if (mode === "mixed") {
      for (const entity of [...rows, ...cols]) {
        mixedTypeCounts[entity.type] = (mixedTypeCounts[entity.type] || 0) + 1;
      }
    }

    const candidatesPerCell = Object.fromEntries(
      Object.entries(validPlayers).map(([key, players]) => [
        key,
        players.length,
      ]),
    );

    // Popularidad del jugador más popular de cada cuadrante.
    // El menor de estos nueve valores debe ser >= 5500.
    const topPopularityPerCell = Object.fromEntries(
      Object.entries(validPlayers).map(([key, players]) => [
        key,
        players.length ? getPopularity(players[0]) : 0,
      ]),
    );

    const minimumTopCellPopularity = Math.min(
      ...Object.values(topPopularityPerCell),
    );

    console.log("[Grid] Grilla generada correctamente", {
      gameType,
      mode,
      attempt: attempt + 1,
      rows: rows.map((item) => item.name),
      cols: cols.map((item) => item.name),
      rowTypes: rows.map((item) => item.type),
      colTypes: cols.map((item) => item.type),
      rowProbabilities: rows.map((item) => item.probability ?? null),
      colProbabilities: cols.map((item) => item.probability ?? null),
      mixedTypeCounts: mode === "mixed" ? mixedTypeCounts : null,
      mixedMaxPerType: mode === "mixed" ? MIXED_MAX_PER_TYPE : null,
      cells: Object.keys(validPlayers).length,
      candidatesPerCell,
      topPopularityPerCell,
      minimumTopCellPopularity,
      maxValidPlayersPerCell: MAX_VALID_PLAYERS_PER_CELL,
      minGridPlayerPopularity: MIN_GRID_PLAYER_POPULARITY,
      minAchievementImportance: MIN_ACHIEVEMENT_IMPORTANCE,
      cacheHit,
      modeCacheHit,
      queryDurationMs,
      indexDurationMs,
      searchDurationMs,
      totalDurationMs,
    });

    return createBaseContent({
      context,
      scopeId,
      gameType,
      payload: {
        rows,
        cols,
        validPlayers,
        maxValidPlayersPerCell: MAX_VALID_PLAYERS_PER_CELL,
        minPlayerPopularity: MIN_GRID_PLAYER_POPULARITY,
      },
    });
  }

  const searchDurationMs = Date.now() - searchStartedAt;
  const totalDurationMs = Date.now() - generationStartedAt;

  console.error("[Grid] No se pudo generar la grilla", {
    gameType,
    mode,
    maxAttempts: MAX_GRID_ATTEMPTS,
    entities: entities.length,
    priorityCandidates: candidates.length,
    totalPlayers: snapshot.players.length,
    minGridPlayerPopularity: MIN_GRID_PLAYER_POPULARITY,
    achievements: snapshot.achievementsById.size,
    cacheHit,
    modeCacheHit,
    queryDurationMs,
    indexDurationMs,
    searchDurationMs,
    totalDurationMs,
  });

  throw new Error(
    `[Grid] No se pudo generar una grilla válida para ${gameType} ` +
      `después de ${MAX_GRID_ATTEMPTS} intentos. ` +
      `Modo: ${mode}. Entidades: ${entities.length}. ` +
      `Candidatas: ${candidates.length}. ` +
      `Jugadores disponibles: ${snapshot.players.length}. ` +
      `Cada cuadrante necesita al menos un jugador con popularity >= ` +
      `${MIN_GRID_PLAYER_POPULARITY}.`,
  );
}

/* =========================================================
   EXPORTS
========================================================= */

export async function generateGridClubsContent({ context, scopeId }) {
  return generateGridContent({
    context,
    scopeId,
    gameType: "grid-clubs",
  });
}

export async function generateGridLeaguesContent({ context, scopeId }) {
  return generateGridContent({
    context,
    scopeId,
    gameType: "grid-leagues",
  });
}

export async function generateGridMixedContent({ context, scopeId }) {
  return generateGridContent({
    context,
    scopeId,
    gameType: "grid-mixed",
  });
}

/* =========================================================
   EXPORTS SOLO PARA TESTS
   =========================================================

   No alteran ninguna logica de generacion. getAchievementIds
   permite verificar el matcheo de logros (achievementId,
   achievementName, sourceTitle, exclusion de needsReview) con
   datos simulados. El hook limpia el cache de snapshot entre
   escenarios de test con datos simulados distintos.
========================================================= */

export { buildAchievementNameIndex, getAchievementIds };

export function resetSnapshotCacheForTests() {
  sharedSnapshot = null;
  sharedSnapshotPromise = null;
  sharedSnapshotExpiresAt = 0;

  /* El snapshot de jugadores es COMPARTIDO con bingo (S-O1):
     el reset de tests lo limpia tambien. */
  resetSharedPlayerSnapshotForTests();
}
