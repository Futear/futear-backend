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
const TOTAL_CELLS = GRID_SIZE * GRID_SIZE;
const PLAYER_POOL_SIZE = 50;
const MIN_CANDIDATES = 12;

const MIN_ACHIEVEMENT_CANDIDATES = 1;
const MIN_ACHIEVEMENT_IMPORTANCE = 70;

const MAX_GENERATION_ATTEMPTS = 150;
const CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_POPULAR_PLAYERS_FOR_POOL = 500;
const POPULARITY_WEIGHT_EXPONENT = 1.5;

let cachedSnapshot = null;
let cachedSnapshotExpiresAt = 0;
let snapshotPromise = null;

/* =========================================================
 * NORMALIZACIÓN Y UTILIDADES
 * ======================================================= */

function normalizeId(value) {
  if (value == null) return "";

  if (typeof value === "object") {
    if (typeof value.toHexString === "function") {
      return value.toHexString().trim().toLowerCase();
    }

    return normalizeId(value._id ?? value.id ?? value.value ?? value.$oid);
  }

  return String(value).trim().toLowerCase();
}

function normalizeText(value) {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s]/gi, "")
    .toLowerCase()
    .trim()
    .replace(/\s+/g, " ");
}

function compactText(value) {
  return normalizeText(value).replace(/\s+/g, "");
}

function displayName(value) {
  if (typeof value === "string") return value.trim();

  return (
    value?.name || value?.shortName || value?.fullName || value?.title || ""
  );
}

/**
 * Nombre para mostrar en objetivos.
 *
 * Prioriza shortName para obtener etiquetas más simples.
 * Si no existe, utiliza el nombre completo como alternativa.
 */
function displayShortName(value) {
  if (typeof value === "string") return value.trim();

  return (
    value?.shortName?.trim?.() ||
    value?.name?.trim?.() ||
    value?.fullName?.trim?.() ||
    value?.title?.trim?.() ||
    ""
  );
}

function unique(values = []) {
  return [...new Set(values.map(normalizeId).filter(Boolean))];
}

function uniqueById(players = []) {
  const result = [];
  const seen = new Set();

  for (const player of players) {
    const id = normalizeId(player?._id);

    if (!id || seen.has(id)) continue;

    seen.add(id);
    result.push(player);
  }

  return result;
}

function shuffle(values = []) {
  const result = [...values];

  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));

    [result[i], result[j]] = [result[j], result[i]];
  }

  return result;
}

/**
 * Orden aleatorio ponderado.
 *
 * Un peso mayor aumenta la probabilidad de que un elemento
 * aparezca antes, sin volver determinista la selección.
 */
function weightedShuffle(items, getWeight) {
  return items
    .map((item) => {
      const rawWeight = Number(getWeight(item));
      const weight =
        Number.isFinite(rawWeight) && rawWeight > 0 ? rawWeight : 0;

      return {
        item,
        key:
          weight > 0
            ? -Math.log(Math.max(Math.random(), 1e-12)) / weight
            : Infinity,
      };
    })
    .filter((entry) => Number.isFinite(entry.key))
    .sort((a, b) => a.key - b.key)
    .map((entry) => entry.item);
}

function getPopularity(player) {
  const value = Number(player?.popularity ?? 0);

  return Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * Popularidad logarítmica.
 *
 * Evita que un jugador con popularidad muy alta tenga un peso
 * desproporcionado frente al resto de los candidatos.
 */
function getPopularityWeight(player) {
  const popularity = getPopularity(player);

  return Math.pow(1 + Math.log1p(popularity), POPULARITY_WEIGHT_EXPONENT);
}

function hasProfileImage(player) {
  return (
    typeof player?.profileImage === "string" &&
    player.profileImage.trim().length > 0
  );
}

function getPlayerName(player) {
  /* SIN fallback a player?.name: `name` nunca formo parte
     de la proyeccion de Bingo (solo la de Grid); la
     proyeccion compartida SI lo expone y este fallback
     cambiaria los nombres de documentos legacy. Se
     preserva el comportamiento actual exacto. */
  return player?.fullName || player?.shortName || "Jugador";
}

function playerForContent(player) {
  const id = normalizeId(player?._id);

  if (!id || !hasProfileImage(player)) return null;

  return {
    _id: id,
    fullName: getPlayerName(player),
    shortName: player.shortName || getPlayerName(player),
    profileImage: player.profileImage.trim(),
    popularity: getPopularity(player),
  };
}

function normalizeEntity(entity, type) {
  const id = normalizeId(entity?._id);

  if (!id) return null;

  return {
    id,
    name: displayName(entity) || "Desconocido",
    shortName: displayShortName(entity) || displayName(entity) || "Desconocido",
    type,
    logoUrl: entity.logoUrl || entity.logo || null,
    probability: Number(entity.probability) || 0,
  };
}

function normalizeStringArray(value) {
  if (Array.isArray(value)) {
    return value.filter((item) => typeof item === "string" && item.trim());
  }

  if (typeof value === "string" && value.trim()) {
    return [value.trim()];
  }

  return [];
}

/* =========================================================
 * CLUBES Y COMPETICIONES
 * ======================================================= */

function getClubStats(player) {
  const raw = player?.clubStats;

  if (Array.isArray(raw)) return raw.filter(Boolean);

  if (raw && typeof raw === "object") {
    return Object.values(raw).filter(Boolean);
  }

  return [];
}

function getClubIds(player, clubsById) {
  const ids = [];

  if (Array.isArray(player.clubs)) {
    ids.push(...player.clubs);
  }

  if (player.currentClub?.clubId) {
    ids.push(player.currentClub.clubId);
  }

  for (const item of player.careerHistory || []) {
    if (item?.clubId) ids.push(item.clubId);
  }

  for (const item of getClubStats(player)) {
    if (item?.clubId) ids.push(item.clubId);
  }

  return unique(ids).filter((id) => clubsById.has(id));
}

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
    if (item?.leagueId) ids.push(item.leagueId);
    if (item?.competitionId) ids.push(item.competitionId);
  }

  for (const item of player.competitionStats || []) {
    if (item?.competitionId) ids.push(item.competitionId);
  }

  return unique(ids).filter((id) => competitionsById.has(id));
}

/* =========================================================
 * POSICIONES
 * ======================================================= */

const POSITION_ALIASES = {
  po: "PO",
  gk: "PO",
  ct: "CT",
  cb: "CT",
  ld: "LD",
  rb: "LD",
  li: "LI",
  lb: "LI",
  mcd: "MCD",
  dm: "MCD",
  cdm: "MCD",
  mc: "MC",
  cm: "MC",
  md: "MD",
  rm: "MD",
  mi: "MI",
  lm: "MI",
  mo: "MO",
  am: "MO",
  cam: "MO",
  ed: "ED",
  rw: "ED",
  ei: "EI",
  lw: "EI",
  sd: "SD",
  ss: "SD",
  dc: "DC",
  st: "DC",
  cf: "DC",
};

const VALID_POSITION_CODES = new Set([
  "PO",
  "CT",
  "LD",
  "LI",
  "MCD",
  "MC",
  "MD",
  "MI",
  "MO",
  "ED",
  "EI",
  "SD",
  "DC",
]);

function normalizePosition(value) {
  const raw = compactText(displayName(value));

  if (!raw) return "";

  const code = raw.toUpperCase();

  if (VALID_POSITION_CODES.has(code)) return code;

  return POSITION_ALIASES[raw] || "";
}

function getPositions(player) {
  const raw = Array.isArray(player?.positions)
    ? player.positions
    : player?.positions
      ? [player.positions]
      : player?.position
        ? [player.position]
        : [];

  return [...new Set(raw.map(normalizePosition).filter(Boolean))];
}

/* =========================================================
 * NACIONALIDADES Y BANDERAS
 * ======================================================= */

function getPrimaryNationality(player) {
  const raw = Array.isArray(player?.nationalities)
    ? player.nationalities[0]
    : player?.nationality;

  if (!raw) return null;

  const name = displayName(raw);

  if (!name) return null;

  const code =
    typeof raw === "object" && typeof raw.code === "string"
      ? raw.code.trim().toLowerCase() || null
      : null;

  const flagImage =
    typeof raw === "object" && typeof raw.flagImage === "string"
      ? raw.flagImage.trim() || null
      : null;

  return {
    name,
    code,
    flagImage,
  };
}

/* =========================================================
 * CONTINENTES
 * ======================================================= */

const CONTINENT_COUNTRIES = {
  Europa: [
    "albania",
    "alemania",
    "germany",
    "andorra",
    "armenia",
    "austria",
    "azerbaiyan",
    "azerbaijan",
    "belgica",
    "belgium",
    "bielorrusia",
    "belarus",
    "bosnia y herzegovina",
    "bosnia and herzegovina",
    "bosnia",
    "bulgaria",
    "chipre",
    "cyprus",
    "croacia",
    "croatia",
    "dinamarca",
    "denmark",
    "escocia",
    "scotland",
    "eslovaquia",
    "slovakia",
    "eslovenia",
    "slovenia",
    "espana",
    "spain",
    "estonia",
    "finlandia",
    "finland",
    "francia",
    "france",
    "georgia",
    "gales",
    "wales",
    "grecia",
    "greece",
    "hungria",
    "hungary",
    "irlanda",
    "ireland",
    "irlanda del norte",
    "northern ireland",
    "islandia",
    "iceland",
    "italia",
    "italy",
    "kosovo",
    "letonia",
    "latvia",
    "liechtenstein",
    "lituania",
    "lithuania",
    "luxemburgo",
    "luxembourg",
    "macedonia del norte",
    "north macedonia",
    "malta",
    "moldavia",
    "moldova",
    "montenegro",
    "noruega",
    "norway",
    "paises bajos",
    "netherlands",
    "holanda",
    "polonia",
    "poland",
    "portugal",
    "republica checa",
    "czech republic",
    "czechia",
    "rumania",
    "romania",
    "rusia",
    "russia",
    "san marino",
    "serbia",
    "suecia",
    "sweden",
    "suiza",
    "switzerland",
    "turquia",
    "turkey",
    "türkiye",
    "ucrania",
    "ukraine",
    "inglaterra",
    "england",
  ],

  Sudamérica: [
    "argentina",
    "bolivia",
    "brasil",
    "brazil",
    "chile",
    "colombia",
    "ecuador",
    "paraguay",
    "peru",
    "uruguay",
    "venezuela",
  ],

  "Norteamérica y centro": [
    "canada",
    "estados unidos",
    "united states",
    "usa",
    "mexico",
    "costa rica",
    "jamaica",
    "honduras",
    "panama",
    "guatemala",
    "haiti",
    "el salvador",
    "cuba",
    "trinidad y tobago",
    "trinidad and tobago",
    "curazao",
    "curacao",
    "republica dominicana",
    "dominican republic",
    "nicaragua",
    "bermudas",
    "bermuda",
    "guadalupe",
    "guadeloupe",
    "martinica",
    "martinique",
    "puerto rico",
  ],

  África: [
    "angola",
    "argelia",
    "algeria",
    "benin",
    "botsuana",
    "botswana",
    "burkina faso",
    "burundi",
    "cabo verde",
    "cape verde",
    "camerun",
    "cameroon",
    "comoras",
    "comoros",
    "congo",
    "republic of the congo",
    "costa de marfil",
    "ivory coast",
    "cote divoire",
    "egipto",
    "egypt",
    "eritrea",
    "etiopia",
    "ethiopia",
    "gabon",
    "gambia",
    "ghana",
    "guinea",
    "guinea ecuatorial",
    "equatorial guinea",
    "guinea bisau",
    "guinea bissau",
    "kenia",
    "kenya",
    "lesoto",
    "lesotho",
    "liberia",
    "libia",
    "libya",
    "madagascar",
    "malaui",
    "malawi",
    "mali",
    "marruecos",
    "morocco",
    "mauricio",
    "mauritius",
    "mauritania",
    "mozambique",
    "namibia",
    "niger",
    "nigeria",
    "republica centroafricana",
    "central african republic",
    "republica democratica del congo",
    "democratic republic of the congo",
    "ruanda",
    "rwanda",
    "senegal",
    "seychelles",
    "sierra leona",
    "sierra leone",
    "somalia",
    "sudafrica",
    "south africa",
    "sudan",
    "sudan del sur",
    "south sudan",
    "tanzania",
    "togo",
    "uganda",
    "zambia",
    "zimbabue",
    "zimbabwe",
  ],

  Asia: [
    "arabia saudita",
    "saudi arabia",
    "bahrein",
    "bahrain",
    "bangladesh",
    "butan",
    "bhutan",
    "brunei",
    "camboya",
    "cambodia",
    "china",
    "corea del norte",
    "north korea",
    "corea del sur",
    "south korea",
    "emiratos arabes unidos",
    "united arab emirates",
    "filipinas",
    "philippines",
    "india",
    "indonesia",
    "iran",
    "iraq",
    "irak",
    "israel",
    "japon",
    "japan",
    "jordania",
    "jordan",
    "kazajistan",
    "kazakhstan",
    "kirguistan",
    "kyrgyzstan",
    "kuwait",
    "laos",
    "libano",
    "lebanon",
    "malasia",
    "malaysia",
    "maldivas",
    "maldives",
    "mongolia",
    "myanmar",
    "nepal",
    "oman",
    "palestina",
    "palestine",
    "qatar",
    "singapur",
    "singapore",
    "siria",
    "syria",
    "sri lanka",
    "tailandia",
    "thailand",
    "taiwan",
    "tayikistan",
    "tajikistan",
    "timor oriental",
    "timor leste",
    "turkmenistan",
    "uzbekistan",
    "vietnam",
    "yemen",
  ],

  Oceanía: [
    "australia",
    "nueva zelanda",
    "new zealand",
    "fiyi",
    "fiji",
    "papua nueva guinea",
    "papua new guinea",
    "samoa",
    "tonga",
    "vanuatu",
    "islas salomon",
    "solomon islands",
  ],
};

const CONTINENT_BY_COUNTRY = new Map();

for (const [continent, countries] of Object.entries(CONTINENT_COUNTRIES)) {
  for (const country of countries) {
    CONTINENT_BY_COUNTRY.set(normalizeText(country), continent);
  }
}

function getContinent(nationality) {
  const name = normalizeText(nationality?.name ?? nationality);

  return CONTINENT_BY_COUNTRY.get(name) || "";
}

/* =========================================================
 * ESTADÍSTICAS
 * ======================================================= */

function toNonNegativeNumber(value) {
  if (value === null || value === undefined || value === "") return 0;

  const number = Number(value);

  return Number.isFinite(number) && number >= 0 ? number : 0;
}

function getStatAliases(stat) {
  const aliases = {
    goals: ["goals", "totalGoals"],
    assists: ["assists", "totalAssists"],
    appearances: ["appearances", "matches", "apps", "totalMatches"],
  };

  return aliases[stat] || [stat];
}

function getStoredTotalStat(player, stat) {
  const totals = player?.totals || {};

  for (const key of getStatAliases(stat)) {
    const value = totals[key];

    if (value === null || value === undefined || value === "") continue;

    const number = Number(value);

    if (Number.isFinite(number) && number >= 0) return number;
  }

  return 0;
}

function getClubTotalStat(player, stat) {
  return getClubStats(player).reduce((sum, item) => {
    const rawValue =
      stat === "appearances"
        ? (item.appearances ?? item.matches ?? item.apps)
        : item[stat];

    return sum + toNonNegativeNumber(rawValue);
  }, 0);
}

function getTotalStat(player, stat) {
  return Math.max(
    getStoredTotalStat(player, stat),
    getClubTotalStat(player, stat),
  );
}

/**
 * Devuelve la estadística acumulada por el jugador en un club concreto.
 *
 * No mezcla estadísticas de otros clubes.
 */
function getClubStatForClub(player, stat, clubId) {
  const targetClubId = normalizeId(clubId);

  if (!targetClubId) return 0;

  return getClubStats(player).reduce((sum, item) => {
    if (normalizeId(item?.clubId) !== targetClubId) {
      return sum;
    }

    const rawValue =
      stat === "appearances"
        ? (item.appearances ?? item.matches ?? item.apps)
        : item[stat];

    return sum + toNonNegativeNumber(rawValue);
  }, 0);
}

/* =========================================================
 * CONSTRUCCIÓN DE OBJETIVOS
 * ======================================================= */

function buildObjective({
  id,
  category,
  title,
  description,
  candidates,
  weight = 1,
  minCandidates,
  extra = {},
}) {
  const requiredCandidates =
    minCandidates ??
    (category === "achievement" ? MIN_ACHIEVEMENT_CANDIDATES : MIN_CANDIDATES);

  const candidateIds = [];
  const validPlayers = [];
  const seen = new Set();

  for (const player of candidates || []) {
    if (!hasProfileImage(player)) continue;

    const normalized = playerForContent(player);

    if (!normalized || seen.has(normalized._id)) continue;

    seen.add(normalized._id);
    candidateIds.push(normalized._id);
    validPlayers.push(normalized);
  }

  if (validPlayers.length < requiredCandidates) return null;

  return {
    id,
    category,
    title,
    description,
    weight,
    ...extra,
    candidateIds,
    validPlayers,
  };
}

/* =========================================================
 * LOGROS Y TÍTULOS
 * ======================================================= */

function isAchievementEnabled(achievement) {
  const importance = Number(achievement?.importance);

  return (
    achievement?.enabled !== false &&
    achievement?.needsReview !== true &&
    Number.isFinite(importance) &&
    importance > MIN_ACHIEVEMENT_IMPORTANCE
  );
}

function buildAchievementNameIndex(achievements = []) {
  const index = new Map();

  for (const achievement of achievements) {
    if (!isAchievementEnabled(achievement)) continue;

    const names = [
      achievement.name,
      achievement.shortName,
      ...normalizeStringArray(achievement.aliases),
      ...normalizeStringArray(achievement.transfermarktNames),
    ];

    for (const name of names) {
      const key = normalizeText(name);

      if (!key || index.has(key)) continue;

      index.set(key, achievement);
    }
  }

  return index;
}

function getPlayerAchievementMatches(
  player,
  achievementsById,
  achievementNameIndex,
) {
  const matches = new Map();

  const entries = Array.isArray(player?.achievements)
    ? player.achievements
    : [];

  for (const entry of entries) {
    if (!entry || entry.needsReview === true) continue;

    let achievement = null;

    const achievementId = normalizeId(entry.achievementId);

    if (achievementId) {
      achievement = achievementsById.get(achievementId) || null;
    }

    if (!achievement) {
      const sourceNames = [entry.achievementName, entry.sourceTitle];

      for (const sourceName of sourceNames) {
        const key = normalizeText(sourceName);

        if (!key) continue;

        const match = achievementNameIndex.get(key);

        if (match) {
          achievement = match;
          break;
        }
      }
    }

    if (!achievement || !isAchievementEnabled(achievement)) continue;

    const catalogId = normalizeId(achievement._id);

    if (!catalogId) continue;

    matches.set(catalogId, achievement);
  }

  return [...matches.values()];
}

/* =========================================================
 * GENERACIÓN DEL POOL DE OBJETIVOS
 * ======================================================= */

/**
 * En contexto club:
 * - Los jugadores ya llegan filtrados por su trayectoria en el club.
 * - Se excluye el club del scope como objetivo trivial.
 * - Las estadísticas globales siguen siendo totales de carrera.
 * - Se agregan estadísticas específicas del club objetivo.
 */
function buildObjectivePool(
  snapshot,
  { scopeClubId = null, scopeClubName = null } = {},
) {
  const {
    players,
    clubsById,
    competitionsById,
    achievements,
    achievementsById,
  } = snapshot;

  const objectives = [];

  const playersByClub = new Map();
  const playersByCompetition = new Map();
  const playersByPosition = new Map();
  const playersByNationality = new Map();
  const playersByContinent = new Map();
  const playersByAchievement = new Map();

  const achievementNameIndex = buildAchievementNameIndex(achievements);

  const addToMap = (map, key, player) => {
    if (!key) return;

    if (!map.has(key)) map.set(key, []);

    map.get(key).push(player);
  };

  let playersWithAchievementEntries = 0;
  let playersWithMatchedAchievements = 0;
  let totalMatchedAchievementEntries = 0;

  for (const player of players) {
    if (!hasProfileImage(player)) continue;

    for (const id of getClubIds(player, clubsById)) {
      addToMap(playersByClub, id, player);
    }

    for (const id of getCompetitionIds(player, competitionsById)) {
      addToMap(playersByCompetition, id, player);
    }

    for (const position of getPositions(player)) {
      addToMap(playersByPosition, position, player);
    }

    const nationality = getPrimaryNationality(player);

    if (nationality) {
      addToMap(playersByNationality, normalizeText(nationality.name), player);

      const continent = getContinent(nationality);

      if (continent) {
        addToMap(playersByContinent, continent, player);
      }
    }

    const playerAchievements = Array.isArray(player.achievements)
      ? player.achievements
      : [];

    if (playerAchievements.length > 0) {
      playersWithAchievementEntries++;
    }

    const matchedAchievements = getPlayerAchievementMatches(
      player,
      achievementsById,
      achievementNameIndex,
    );

    if (matchedAchievements.length > 0) {
      playersWithMatchedAchievements++;
    }

    totalMatchedAchievementEntries += matchedAchievements.length;

    for (const achievement of matchedAchievements) {
      addToMap(playersByAchievement, normalizeId(achievement._id), player);
    }
  }

  /* ---------------- CLUBES ---------------- */

  for (const [clubId, candidates] of playersByClub) {
    // El propio club del scope no aporta información:
    // todos los jugadores del pool ya pasaron por él.
    if (scopeClubId && clubId === scopeClubId) continue;

    const club = clubsById.get(clubId);

    if (!club) continue;

    const entity = normalizeEntity(club, "club");

    if (!entity) continue;

    const clubName = entity.shortName;

    const objective = buildObjective({
      id: `club:${clubId}`,
      category: "club",
      title: `Jugó en ${clubName}`,
      description: `Haber jugado en el club ${clubName}.`,
      candidates,
      weight: entity.probability,
      extra: {
        entityId: clubId,
        entityName: clubName,
        fullEntityName: entity.name,
        image: entity.logoUrl,
        probability: entity.probability,
      },
    });

    if (objective) objectives.push(objective);
  }

  /* ---------------- COMPETICIONES ---------------- */

  for (const [competitionId, candidates] of playersByCompetition) {
    const competition = competitionsById.get(competitionId);

    if (!competition) continue;

    const entity = normalizeEntity(competition, "competition");

    if (!entity) continue;

    const objective = buildObjective({
      id: `competition:${competitionId}`,
      category: "competition",
      title: `Jugó en ${entity.name}`,
      description: `Haber participado en ${entity.name}.`,
      candidates,
      weight: entity.probability,
      extra: {
        entityId: competitionId,
        entityName: entity.name,
        image: entity.logoUrl,
        probability: entity.probability,
      },
    });

    if (objective) objectives.push(objective);
  }

  /* ---------------- POSICIONES ---------------- */

  for (const [position, candidates] of playersByPosition) {
    if (!VALID_POSITION_CODES.has(position)) continue;

    const objective = buildObjective({
      id: `position:${position}`,
      category: "position",
      title: `Posición: ${position}`,
      description: `Su posición registrada incluye el código ${position}.`,
      candidates,
      extra: {
        position,
        positionCode: position,
        positionLabel: position,
      },
    });

    if (objective) objectives.push(objective);
  }

  /* ---------------- NACIONALIDADES ---------------- */

  for (const [nationalityKey, candidates] of playersByNationality) {
    const nationality = candidates
      .map(getPrimaryNationality)
      .find((item) => item && normalizeText(item.name) === nationalityKey);

    if (!nationality) continue;

    const objective = buildObjective({
      id: `nationality:${nationalityKey}`,
      category: "nationality",
      title: `Nacionalidad: ${nationality.name}`,
      description: `Tener registrada como nacionalidad principal a ${nationality.name}.`,
      candidates,
      extra: {
        nationality,
        nationalityName: nationality.name,
        nationalityCode: nationality.code,
        flagImage: nationality.flagImage,
      },
    });

    if (objective) objectives.push(objective);
  }

  /* ---------------- CONTINENTES ---------------- */

  for (const [continent, candidates] of playersByContinent) {
    const objective = buildObjective({
      id: `continent:${normalizeText(continent)}`,
      category: "continent",
      title: `Nacionalidad de ${continent}`,
      description: `Tener una nacionalidad principal de ${continent}.`,
      candidates,
      extra: {
        continent,
      },
    });

    if (objective) objectives.push(objective);
  }

  /* ---------------- TÍTULOS, PREMIOS Y LOGROS ---------------- */

  const categoryLabels = {
    team_title: "Título",
    individual_award: "Premio",
    top_scorer: "Máximo goleador",
    individual_record: "Récord",
    other: "Logro",
  };

  let achievementObjectivesCreated = 0;
  let teamTitleObjectivesCreated = 0;

  const achievementDiagnostics = [];

  for (const [achievementId, rawCandidates] of playersByAchievement) {
    const achievement = achievementsById.get(achievementId);

    if (!achievement || !isAchievementEnabled(achievement)) continue;

    const importance = Number(achievement.importance);

    if (
      !Number.isFinite(importance) ||
      importance <= MIN_ACHIEVEMENT_IMPORTANCE
    ) {
      continue;
    }

    const candidates = uniqueById(rawCandidates);
    const categoryLabel = categoryLabels[achievement.category] || "Logro";

    const achievementName = displayShortName(achievement) || "Logro";

    const objective = buildObjective({
      id: `achievement:${achievementId}`,
      category: "achievement",
      title: `${categoryLabel}: ${achievementName}`,
      description:
        achievement.description || `Haber conseguido ${achievementName}.`,
      candidates,
      minCandidates: MIN_ACHIEVEMENT_CANDIDATES,
      weight: importance,
      extra: {
        achievementId,
        achievementSlug: achievement.slug,
        achievementName,
        fullAchievementName: achievement.name || achievementName,
        achievementCategory: achievement.category,
        importance,
        image: achievement.image || null,
        competitionId: normalizeId(achievement.competitionId) || null,
      },
    });

    achievementDiagnostics.push({
      id: achievementId,
      name: achievementName,
      fullName: achievement.name || achievementName,
      category: achievement.category,
      importance,
      matchedPlayers: candidates.length,
      objectiveCreated: Boolean(objective),
    });

    if (!objective) continue;

    objectives.push(objective);
    achievementObjectivesCreated++;

    if (achievement.category === "team_title") {
      teamTitleObjectivesCreated++;
    }
  }

  /* ---------------- ESTADÍSTICAS ---------------- */

  const statDefinitions = [
    { stat: "goals", threshold: 100, label: "100 goles o más" },
    { stat: "goals", threshold: 200, label: "200 goles o más" },
    { stat: "goals", threshold: 300, label: "300 goles o más" },
    { stat: "assists", threshold: 30, label: "30 asistencias o más" },
    { stat: "assists", threshold: 50, label: "50 asistencias o más" },
    { stat: "appearances", threshold: 100, label: "100 partidos o más" },
    { stat: "appearances", threshold: 200, label: "200 partidos o más" },
    { stat: "appearances", threshold: 300, label: "300 partidos o más" },
  ];

  // Estadísticas globales: totales de carrera del jugador.
  for (const item of statDefinitions) {
    const candidates = players.filter(
      (player) =>
        hasProfileImage(player) &&
        getTotalStat(player, item.stat) >= item.threshold,
    );

    const objective = buildObjective({
      id: `stat:${item.stat}:${item.threshold}`,
      category: "stat",
      title: item.label,
      description: `Registrar ${item.label.toLowerCase()} en su carrera.`,
      candidates,
      extra: {
        stat: item.stat,
        threshold: item.threshold,
        statScope: "global",
      },
    });

    if (objective) objectives.push(objective);
  }

  // Estadísticas específicas del club del scope.
  if (scopeClubId) {
    const clubLabel = scopeClubName || "este club";

    for (const item of statDefinitions) {
      const candidates = players.filter(
        (player) =>
          hasProfileImage(player) &&
          getClubStatForClub(player, item.stat, scopeClubId) >= item.threshold,
      );

      const objective = buildObjective({
        id: `stat:club:${scopeClubId}:${item.stat}:${item.threshold}`,
        category: "stat",
        title: `${item.label} en ${clubLabel}`,
        description: `Registrar ${item.label.toLowerCase()} jugando en ${clubLabel}.`,
        candidates,
        extra: {
          stat: item.stat,
          threshold: item.threshold,
          statScope: "club",
          entityId: scopeClubId,
          entityName: clubLabel,
        },
      });

      if (objective) objectives.push(objective);
    }
  }

  console.info("[Bingo] Diagnóstico de objetivos", {
    players: players.length,
    scopeClubId,
    scopeClubName,
    playersWithAchievementEntries,
    playersWithMatchedAchievements,
    totalMatchedAchievementEntries,
    catalogAchievements: achievements.length,
    achievementsAboveThreshold:
      achievements.filter(isAchievementEnabled).length,
    achievementIdsWithCandidates: playersByAchievement.size,
    achievementObjectivesCreated,
    teamTitleObjectivesCreated,

    achievements: achievementDiagnostics
      .sort(
        (a, b) =>
          b.importance - a.importance || b.matchedPlayers - a.matchedPlayers,
      )
      .slice(0, 100),

    positions: [...playersByPosition.keys()],
    nationalities: playersByNationality.size,
    continents: [...playersByContinent.keys()],
    totalObjectives: objectives.length,

    objectivesByCategory: objectives.reduce((counts, objective) => {
      counts[objective.category] = (counts[objective.category] || 0) + 1;
      return counts;
    }, {}),
  });

  return objectives;
}

/* =========================================================
 * SOLUCIÓN DE LA GRILLA
 *
 * Asigna nueve jugadores diferentes.
 * ======================================================= */

function findDistinctSolution(objectives) {
  if (objectives.length !== TOTAL_CELLS) return null;

  const ordered = objectives
    .map((objective, originalIndex) => {
      const playersById = new Map(
        (objective.validPlayers || []).map((player) => [
          normalizeId(player._id),
          player,
        ]),
      );

      const candidates = weightedShuffle(
        [...new Set(objective.candidateIds || [])]
          .map((id) => ({
            id: normalizeId(id),
            player: playersById.get(normalizeId(id)),
          }))
          .filter((item) => item.id && item.player),
        (item) => getPopularityWeight(item.player),
      ).map((item) => item.id);

      return {
        originalIndex,
        candidates,
      };
    })
    .sort((a, b) => a.candidates.length - b.candidates.length);

  const playerToObjective = new Map();

  function assign(orderedIndex, visitedPlayers) {
    const current = ordered[orderedIndex];

    for (const playerId of current.candidates) {
      if (visitedPlayers.has(playerId)) continue;

      visitedPlayers.add(playerId);

      const previousObjective = playerToObjective.get(playerId);

      if (
        previousObjective === undefined ||
        assign(previousObjective, visitedPlayers)
      ) {
        playerToObjective.set(playerId, orderedIndex);
        return true;
      }
    }

    return false;
  }

  for (let i = 0; i < ordered.length; i++) {
    if (!assign(i, new Set())) return null;
  }

  const solution = new Array(TOTAL_CELLS);

  for (const [playerId, orderedIndex] of playerToObjective) {
    const originalIndex = ordered[orderedIndex].originalIndex;
    solution[originalIndex] = playerId;
  }

  if (
    solution.some((playerId) => !playerId) ||
    new Set(solution).size !== TOTAL_CELLS
  ) {
    return null;
  }

  return solution;
}

function hasDistinctSolution(objectives) {
  return Boolean(findDistinctSolution(objectives));
}

/* =========================================================
 * PESOS Y SELECCIÓN DE OBJETIVOS
 * ======================================================= */

function getObjectiveWeight(objective, objectivePool = []) {
  if (objective.category === "club" || objective.category === "competition") {
    const sameCategory = objectivePool.filter(
      (item) =>
        item.category === objective.category && Number(item.probability) > 0,
    );

    const maxProbability = Math.max(
      0,
      ...sameCategory.map((item) => Number(item.probability) || 0),
    );

    const probability = Math.max(0, Number(objective.probability) || 0);

    if (maxProbability <= 0 || probability <= 0) return 0;

    const normalizedProbability = Math.min(1, probability / maxProbability);

    return 0.5 + 9 * Math.pow(normalizedProbability, 0.7);
  }

  if (objective.category === "achievement") {
    const importance = Math.max(0, Number(objective.importance) || 0);

    const categoryBonus =
      objective.achievementCategory === "team_title" ? 0.5 : 0;

    return 1 + (importance / 100) * 2 + categoryBonus;
  }

  return Math.max(1, Number(objective.weight) || 1);
}

function selectObjectives(objectivePool) {
  const categoryLimits = {
    club: 3,
    competition: 2,
    achievement: 1,
    position: 2,
    nationality: 2,
    continent: 1,
    stat: 2,
  };

  const eligible = objectivePool.filter(
    (objective) => getObjectiveWeight(objective, objectivePool) > 0,
  );

  if (eligible.length < TOTAL_CELLS) return null;

  const achievements = eligible.filter(
    (objective) => objective.category === "achievement",
  );

  const forcedOrder = weightedShuffle(achievements, (objective) =>
    getObjectiveWeight(objective, objectivePool),
  );

  const categories = [
    ...new Set(eligible.map((objective) => objective.category)),
  ];

  for (let attempt = 0; attempt < MAX_GENERATION_ATTEMPTS; attempt++) {
    const selected = [];
    const selectedIds = new Set();
    const categoryCounts = new Map();

    const addObjective = (objective) => {
      if (!objective || selectedIds.has(objective.id)) {
        return false;
      }

      const count = categoryCounts.get(objective.category) || 0;
      const limit = categoryLimits[objective.category] ?? 1;

      if (count >= limit) return false;

      selected.push(objective);
      selectedIds.add(objective.id);
      categoryCounts.set(objective.category, count + 1);

      return true;
    };

    // Como máximo un título, premio, récord u otro logro por grilla.
    if (forcedOrder.length > 0) {
      const preferred = forcedOrder[attempt % forcedOrder.length];
      addObjective(preferred);
    }

    // Primero se intenta representar varias categorías distintas.
    const shuffledCategories = shuffle(
      categories.filter((category) => category !== "achievement"),
    );

    for (const category of shuffledCategories) {
      if (selected.length >= TOTAL_CELLS) break;

      const candidates = eligible.filter(
        (objective) =>
          objective.category === category && !selectedIds.has(objective.id),
      );

      const weightedCandidates = weightedShuffle(candidates, (objective) =>
        getObjectiveWeight(objective, objectivePool),
      );

      for (const candidate of weightedCandidates) {
        if (addObjective(candidate)) break;
      }
    }

    // Completa las casillas restantes respetando los límites.
    const remaining = weightedShuffle(
      eligible.filter((objective) => !selectedIds.has(objective.id)),
      (objective) => getObjectiveWeight(objective, objectivePool),
    );

    for (const objective of remaining) {
      if (selected.length >= TOTAL_CELLS) break;

      addObjective(objective);
    }

    if (selected.length === TOTAL_CELLS && hasDistinctSolution(selected)) {
      return selected;
    }
  }

  return null;
}

/* =========================================================
 * INSTRUMENTACIÓN POR CONSULTA
 * ======================================================= */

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
 * CARGA Y CACHÉ DEL SNAPSHOT
 * ======================================================= */

async function loadSnapshot() {
  /* Duracion de la carga del snapshot (Mongo vs memoria). */
  const loadStartedAt = performance.now();

  const currentTime = Date.now();

  if (cachedSnapshot && currentTime < cachedSnapshotExpiresAt) {
    return {
      snapshot: cachedSnapshot,
      cacheHit: true,
      loadDurationMs: elapsedMs(loadStartedAt),
    };
  }

  if (snapshotPromise) {
    /* Snapshot en carga por otro juego: la espera SI cuenta
       como tiempo de carga para este consumidor. */
    const promiseStartedAt = performance.now();

    const snapshot = await snapshotPromise;

    return {
      snapshot,
      cacheHit: true,
      loadDurationMs: elapsedMs(promiseStartedAt),
    };
  }

  const pending = (async () => {
    /* Métricas individuales de las 4 consultas del snapshot
       (solo se registran en la carga fresca; los cache hits
       de memoria no pasan por acá). */
    const queries = {};

    const [rawPlayers, rawClubs, rawCompetitions, rawAchievementCatalog] =
      await Promise.all([
        /* S-O1: la consulta de jugadores es COMPARTIDA con
           Grid (una sola ejecucion por generacion fria). El
           derive de Bingo (filtro de imagen + sort) no
           cambia. */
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

        // Se cargan todos los clubes para resolver trayectorias históricas.
        measureSnapshotQuery(queries, "clubs", () =>
          Club.find({})
            .select("_id name shortName logoUrl logo probability")
            .lean(),
        ),

        measureSnapshotQuery(queries, "competitions", () =>
          Competition.find({
            probability: { $gt: 0 },
          })
            .select("_id name shortName logoUrl logo probability")
            .lean(),
        ),

        measureSnapshotQuery(queries, "achievements", () =>
          Achievement.find({
            importance: {
              $gt: MIN_ACHIEVEMENT_IMPORTANCE,
            },
          })
            .select(
              [
                "_id",
                "name",
                "shortName",
                "slug",
                "aliases",
                "transfermarktNames",
                "category",
                "description",
                "importance",
                "image",
                "competitionId",
                "enabled",
                "needsReview",
              ].join(" "),
            )
            .lean(),
        ),
      ]);

    const players = (rawPlayers || [])
      .filter((player) => player?._id && hasProfileImage(player))
      .sort((a, b) => getPopularity(b) - getPopularity(a));

    const clubsById = new Map(
      (rawClubs || []).map((club) => [normalizeId(club._id), club]),
    );

    const competitionsById = new Map(
      (rawCompetitions || [])
        .filter((competition) => Number(competition.probability) > 0)
        .map((competition) => [normalizeId(competition._id), competition]),
    );

    const allHighImportanceAchievements = rawAchievementCatalog || [];

    /* Game feature OFF (default): catalogo logros vacio ->
       achievementsById / achievementNameIndex sin entradas ->
       getPlayerAchievementMatches no matchea -> sin objetivos
       de categoria achievement en la grilla. Los jugadores NO
       se filtran por logros incompletos. Ver
       src/config/gameFeatures.js. */
    const achievements = isAchievementsEnabled()
      ? allHighImportanceAchievements.filter(isAchievementEnabled)
      : [];

    const achievementsById = new Map(
      achievements
        .map((achievement) => [normalizeId(achievement._id), achievement])
        .filter(([id]) => Boolean(id)),
    );

    const snapshot = {
      players,
      clubsById,
      competitionsById,
      achievements,
      achievementsById,
    };

    console.info("[Bingo] Snapshot cargado", {
      cacheHit: false,

      /* S-O1: playersFound cuenta TODOS los documentos del
         snapshot compartido (la consulta ya no filtra por
         imagen; el conjunto efectivo es playersWithImage). */
      playersFound: (rawPlayers || []).length,
      playersWithImage: players.length,
      clubs: clubsById.size,
      clubsWithProbability: [...clubsById.values()].filter(
        (club) => Number(club.probability) > 0,
      ).length,
      competitions: competitionsById.size,

      achievementCatalogAbove70: allHighImportanceAchievements.length,
      achievementsEligible: achievements.length,

      achievementsDisabled: allHighImportanceAchievements.filter(
        (item) => item.enabled === false,
      ).length,

      achievementsNeedsReview: allHighImportanceAchievements.filter(
        (item) => item.needsReview === true,
      ).length,

      achievementsWithoutValidCategory: achievements.filter(
        (item) =>
          ![
            "team_title",
            "individual_award",
            "top_scorer",
            "individual_record",
            "other",
          ].includes(item.category),
      ).length,

      teamTitlesAbove70: achievements.filter(
        (item) => item.category === "team_title",
      ).length,

      maxPlayerPool: PLAYER_POOL_SIZE,

      /* Duracion de las 4 consultas de carga (solo en la carga
         fresca; los cache hits de memoria reportan 0). */
      loadDurationMs: elapsedMs(loadStartedAt),

      /* Metricas por consulta: coleccion, duracion y cantidad
         de documentos recuperados. Solo en carga fresca. */
      queries,
    });

    return snapshot;
  })();

  snapshotPromise = pending;

  try {
    cachedSnapshot = await pending;
    cachedSnapshotExpiresAt = Date.now() + CACHE_TTL_MS;

    return {
      snapshot: cachedSnapshot,
      cacheHit: false,
      loadDurationMs: elapsedMs(loadStartedAt),
    };
  } finally {
    if (snapshotPromise === pending) {
      snapshotPromise = null;
    }
  }
}
/* =========================================================
 * POOL FINAL DE JUGADORES
 * ======================================================= */

/**
 * Construye el pool final de hasta 50 jugadores.
 *
 * En contexto club, `players` ya contiene exclusivamente
 * jugadores que pasaron por el club objetivo.
 *
 * El fallback de popularidad también utiliza ese mismo universo,
 * por lo que nunca introduce jugadores de otros clubes.
 */
function buildPlayerPool(objectives, solutionIds, players) {
  const selectedById = new Map();
  const playersById = new Map();

  for (const player of players) {
    const normalized = playerForContent(player);

    if (normalized) {
      playersById.set(normalized._id, normalized);
    }
  }

  const addPlayer = (playerOrId) => {
    if (selectedById.size >= PLAYER_POOL_SIZE) return;

    const id =
      typeof playerOrId === "string"
        ? normalizeId(playerOrId)
        : normalizeId(playerOrId?._id);

    if (!id || selectedById.has(id)) return;

    const player =
      typeof playerOrId === "string"
        ? playersById.get(id)
        : playerForContent(playerOrId);

    if (!player) return;

    // Protección adicional: solo se agregan jugadores del snapshot recibido.
    if (!playersById.has(id)) return;

    selectedById.set(id, player);
  };

  // 1. Reservar los nueve jugadores de la solución.
  for (const id of solutionIds) {
    addPlayer(id);
  }

  if (selectedById.size !== TOTAL_CELLS) {
    throw new Error(
      "[Bingo] No se pudieron reservar los nueve jugadores de la solución.",
    );
  }

  // 2. Mezclar los candidatos de cada objetivo.
  const candidatesByObjective = objectives.map((objective) =>
    weightedShuffle(objective.validPlayers || [], getPopularityWeight),
  );

  // 3. Repartir candidatos entre objetivos.
  let candidateIndex = 0;

  while (selectedById.size < PLAYER_POOL_SIZE) {
    let added = false;

    for (const candidates of candidatesByObjective) {
      const player = candidates[candidateIndex];

      if (!player) continue;

      const before = selectedById.size;

      addPlayer(player);

      if (selectedById.size > before) {
        added = true;
      }

      if (selectedById.size >= PLAYER_POOL_SIZE) break;
    }

    const exhausted = candidatesByObjective.every(
      (candidates) => candidateIndex >= candidates.length,
    );

    if (!added && exhausted) break;

    candidateIndex++;
  }

  // 4. Completar con jugadores populares variados.
  if (selectedById.size < PLAYER_POOL_SIZE) {
    const popularCandidates = players
      .filter(hasProfileImage)
      .slice(0, MAX_POPULAR_PLAYERS_FOR_POOL);

    const randomizedPopular = weightedShuffle(
      popularCandidates,
      getPopularityWeight,
    );

    for (const player of randomizedPopular) {
      addPlayer(player);

      if (selectedById.size >= PLAYER_POOL_SIZE) break;
    }
  }

  const pool = shuffle([...selectedById.values()]);

  if (pool.length > PLAYER_POOL_SIZE) {
    throw new Error(
      "[Bingo] El pool superó el máximo permitido de 50 jugadores.",
    );
  }

  return pool;
}

/* =========================================================
 * RESPUESTA BASE
 * ======================================================= */

function createBaseContent({ context, scopeId, payload }) {
  const generatedAt = Date.now();

  return {
    type: "generated",
    gameType: "bingo",
    context,
    scopeId: scopeId || null,
    generatedAt,
    seed: `${context}-${scopeId || "global"}-bingo-${generatedAt}`,
    payload,
  };
}

/* =========================================================
 * RESOLUCIÓN DEL CLUB DEL SCOPE
 * ======================================================= */

/**
 * El generador necesita el _id real del documento Club.
 *
 * Se acepta:
 * - entityId: ID real del club.
 * - scopeId: como fallback, si coincide con el ID del club.
 * - scopeId.entityId: si el scope llega como objeto.
 */
function resolveScopeClubId({ entityId }) {
  return normalizeId(entityId);
}

/* =========================================================
 * FILTRADO DE JUGADORES POR TRAYECTORIA
 * ======================================================= */

/**
 * Incluye jugadores que hayan pasado por el club en cualquier
 * momento de su carrera:
 *
 * - clubs
 * - currentClub.clubId
 * - careerHistory[].clubId
 * - clubStats[].clubId
 *
 * No se limita al club actual.
 */
function filterPlayersByClub(players, clubsById, scopeClubId) {
  return players.filter((player) => {
    const clubIds = getClubIds(player, clubsById);

    return clubIds.includes(scopeClubId);
  });
}

/* =========================================================
 * DIAGNÓSTICO DE DISTRIBUCIÓN
 * ======================================================= */

function getCurrentClubDistribution(players) {
  const distribution = new Map();

  for (const player of players) {
    const clubId = normalizeId(player?.currentClub?.clubId);

    if (!clubId) {
      distribution.set(
        "sin-club-actual",
        (distribution.get("sin-club-actual") || 0) + 1,
      );
      continue;
    }

    distribution.set(clubId, (distribution.get(clubId) || 0) + 1);
  }

  return [...distribution.entries()]
    .map(([clubId, count]) => ({
      clubId,
      count,
    }))
    .sort((a, b) => b.count - a.count);
}

/* =========================================================
 * GENERADOR PRINCIPAL
 * ======================================================= */

export async function generateBingoContent({ context, scopeId, entityId }) {
  const startedAt = Date.now();

  // Solo se habilitan los contextos soportados.
  if (context !== "global" && context !== "club") {
    return createBaseContent({
      context,
      scopeId,
      payload: {},
    });
  }

  const { snapshot, cacheHit, loadDurationMs } = await loadSnapshot();

  let generationSnapshot = snapshot;
  let scopeClubId = null;
  let scopeClubName = null;

  /* ---------------- CONTEXTO CLUB ---------------- */

  if (context === "club") {
    scopeClubId = resolveScopeClubId({ entityId });

    if (!scopeClubId) {
      throw new Error(
        "[Bingo] El contexto club requiere entityId con el _id real del club.",
      );
    }

    const scopeClub = snapshot.clubsById.get(scopeClubId);

    if (!scopeClub) {
      throw new Error(
        `[Bingo] No se encontró el club ${scopeClubId} en la base de datos.`,
      );
    }

    scopeClubName = scopeClub.name;

    // Restringir todo el Bingo a jugadores que hayan
    // pertenecido al club identificado por entityId.
    // No modificar el snapshot compartido.
    generationSnapshot = {
      ...snapshot,
      players: filterPlayersByClub(
        snapshot.players,
        snapshot.clubsById,
        scopeClubId,
      ),
    };

    if (generationSnapshot.players.length < TOTAL_CELLS) {
      throw new Error(
        `[Bingo] No hay suficientes jugadores con pasado en ${scopeClubName} ` +
          `(${generationSnapshot.players.length}/${TOTAL_CELLS}).`,
      );
    }
  }

  /* ---------------- OBJETIVOS ---------------- */

  const objectivePoolStartedAt = performance.now();

  const objectivePool = buildObjectivePool(generationSnapshot, {
    scopeClubId,
    scopeClubName,
  });

  const objectivePoolMs = elapsedMs(objectivePoolStartedAt);

  console.info("[Bingo] Disponibilidad de objetivos", {
    cacheHit,
    snapshotLoadMs: loadDurationMs,
    objectivePoolMs,
    context,
    scopeId,
    scopeClubId,
    scopeClubName,
    playersEvaluated: generationSnapshot.players.length,
    clubs: generationSnapshot.clubsById.size,
    competitions: generationSnapshot.competitionsById.size,
    achievementsAbove70: generationSnapshot.achievements.length,
    objectivePool: objectivePool.length,

    achievementObjectives: objectivePool.filter(
      (objective) => objective.category === "achievement",
    ).length,

    teamTitleObjectives: objectivePool.filter(
      (objective) =>
        objective.category === "achievement" &&
        objective.achievementCategory === "team_title",
    ).length,

    individualAwardObjectives: objectivePool.filter(
      (objective) =>
        objective.category === "achievement" &&
        objective.achievementCategory === "individual_award",
    ).length,

    globalStatObjectives: objectivePool.filter(
      (objective) =>
        objective.category === "stat" && objective.statScope === "global",
    ).length,

    clubStatObjectives: objectivePool.filter(
      (objective) =>
        objective.category === "stat" && objective.statScope === "club",
    ).length,
  });

  /* ---------------- SELECCIÓN DE GRILLA ---------------- */

  /* Duracion de seleccion + solucion + pool + validaciones:
     la fase de CPU que NO es carga de datos. */
  const selectionStartedAt = performance.now();

  const objectives = selectObjectives(objectivePool);

  if (!objectives) {
    console.error("[Bingo] No se encontró una grilla válida", {
      context,
      scopeId,
      scopeClubId,
      scopeClubName,
      objectivePool: objectivePool.length,

      objectivesByCategory: objectivePool.reduce((counts, objective) => {
        counts[objective.category] = (counts[objective.category] || 0) + 1;
        return counts;
      }, {}),

      availableAchievements: objectivePool
        .filter((objective) => objective.category === "achievement")
        .map((objective) => ({
          title: objective.title,
          importance: objective.importance,
          category: objective.achievementCategory,
          candidates: objective.candidateIds.length,
        })),

      availableStats: objectivePool
        .filter((objective) => objective.category === "stat")
        .map((objective) => ({
          title: objective.title,
          stat: objective.stat,
          threshold: objective.threshold,
          statScope: objective.statScope,
          candidates: objective.candidateIds.length,
        })),

      playersEvaluated: generationSnapshot.players.length,
      snapshotLoadMs: loadDurationMs,
      objectivePoolMs,
      selectionMs: elapsedMs(selectionStartedAt),
    });

    throw new Error(
      "[Bingo] No se pudo generar una grilla válida con nueve objetivos y nueve jugadores distintos.",
    );
  }

  /* ---------------- SOLUCIÓN ---------------- */

  const solutionIds = findDistinctSolution(objectives);

  if (
    !solutionIds ||
    solutionIds.length !== TOTAL_CELLS ||
    new Set(solutionIds).size !== TOTAL_CELLS
  ) {
    throw new Error(
      "[Bingo] La grilla seleccionada no tiene una solución válida.",
    );
  }

  /* ---------------- POOL DE 50 JUGADORES ---------------- */

  const playerPool = buildPlayerPool(
    objectives,
    solutionIds,
    generationSnapshot.players,
  );

  const playerPoolIds = new Set(playerPool.map((player) => player._id));

  // Protección extra para contexto club:
  // ningún jugador externo puede entrar en el pool.
  if (context === "club") {
    const allowedPlayerIds = new Set(
      generationSnapshot.players.map((player) => normalizeId(player._id)),
    );

    const externalPlayers = playerPool.filter(
      (player) => !allowedPlayerIds.has(normalizeId(player._id)),
    );

    if (externalPlayers.length > 0) {
      throw new Error(
        "[Bingo] Se detectaron jugadores externos al club dentro del pool.",
      );
    }
  }

  /* ---------------- NORMALIZACIÓN DE OBJETIVOS ---------------- */

  const normalizedObjectives = objectives.map(
    ({ candidateIds, validPlayers, ...objective }, index) => {
      const assignedPlayerId = solutionIds[index];

      const validPlayerIds = [
        ...new Set(candidateIds.filter((id) => playerPoolIds.has(id))),
      ];

      if (
        !validPlayerIds.includes(assignedPlayerId) &&
        playerPoolIds.has(assignedPlayerId)
      ) {
        validPlayerIds.unshift(assignedPlayerId);
      }

      return {
        ...objective,
        row: Math.floor(index / GRID_SIZE),
        col: index % GRID_SIZE,
        validPlayerIds,
      };
    },
  );

  /* ---------------- VALIDACIONES FINALES ---------------- */

  for (let index = 0; index < normalizedObjectives.length; index++) {
    const objective = normalizedObjectives[index];
    const assignedPlayerId = solutionIds[index];

    if (
      !playerPoolIds.has(assignedPlayerId) ||
      !objective.validPlayerIds.includes(assignedPlayerId)
    ) {
      throw new Error(
        `[Bingo] El objetivo ${objective.id} no conserva su jugador asignado dentro del pool.`,
      );
    }

    if (objective.validPlayerIds.length === 0) {
      throw new Error(
        `[Bingo] El objetivo ${objective.id} quedó sin candidatos dentro del pool.`,
      );
    }

    if (
      Object.hasOwn(objective, "candidateIds") ||
      Object.hasOwn(objective, "validPlayers")
    ) {
      throw new Error(
        `[Bingo] Se detectaron propiedades internas en el objetivo ${objective.id}.`,
      );
    }
  }

  /* ---------------- DIAGNÓSTICOS FINALES ---------------- */

  const achievementObjectivesSelected = normalizedObjectives.filter(
    (objective) => objective.category === "achievement",
  );

  const teamTitlesSelected = normalizedObjectives.filter(
    (objective) =>
      objective.category === "achievement" &&
      objective.achievementCategory === "team_title",
  );

  const globalStatsSelected = normalizedObjectives.filter(
    (objective) =>
      objective.category === "stat" && objective.statScope === "global",
  );

  const clubStatsSelected = normalizedObjectives.filter(
    (objective) =>
      objective.category === "stat" && objective.statScope === "club",
  );

  /* El pool contiene objetos normalizados por playerForContent
     (solo _id, nombre, imagen y popularidad), por lo que NO
     conservan currentClub. Para el diagnostico se resuelven los
     documentos ORIGINALES del snapshot por _id: la distribucion
     representa a los jugadores realmente seleccionados sin
     agregar currentClub al payload del juego. */
  const poolDocsById = new Map(
    generationSnapshot.players.map((player) => [
      normalizeId(player._id),
      player,
    ]),
  );

  const currentClubDistribution = getCurrentClubDistribution(
    playerPool.map((player) => poolDocsById.get(player._id) || player),
  );

  console.info("[Bingo] Grilla generada", {
    context,
    scopeId,
    scopeClubId,
    scopeClubName,

    objectives: normalizedObjectives.map((objective, index) => ({
      title: objective.title,
      category: objective.category,
      achievementCategory: objective.achievementCategory || null,
      importance: objective.importance,
      probability: objective.probability,
      candidates: objective.validPlayerIds.length,
      assignedPlayerId: solutionIds[index],
      positionCode: objective.positionCode || null,
      nationality: objective.nationalityName || null,
      continent: objective.continent || null,
      stat: objective.stat || null,
      threshold: objective.threshold || null,
      statScope: objective.statScope || null,
    })),

    objectivesByCategory: normalizedObjectives.reduce((counts, objective) => {
      counts[objective.category] = (counts[objective.category] || 0) + 1;
      return counts;
    }, {}),

    achievementObjectivesSelected: achievementObjectivesSelected.length,
    teamTitlesSelected: teamTitlesSelected.length,
    globalStatsSelected: globalStatsSelected.length,
    clubStatsSelected: clubStatsSelected.length,

    playerPool: playerPool.length,

    uniquePlayersInPool: new Set(playerPool.map((player) => player._id)).size,

    currentClubDistribution,

    popularity: {
      minimum: Math.min(...playerPool.map((player) => player.popularity)),

      maximum: Math.max(...playerPool.map((player) => player.popularity)),

      average: Math.round(
        playerPool.reduce((sum, player) => sum + player.popularity, 0) /
          Math.max(1, playerPool.length),
      ),
    },

    maxPlayerPool: PLAYER_POOL_SIZE,
    minAchievementImportanceExclusive: MIN_ACHIEVEMENT_IMPORTANCE,
    durationMs: Date.now() - startedAt,
    snapshotLoadMs: loadDurationMs,
    objectivePoolMs,
    selectionMs: elapsedMs(selectionStartedAt),
  });

  /* ---------------- RESPUESTA ---------------- */

  return createBaseContent({
    context,
    scopeId,
    payload: {
      rows: GRID_SIZE,
      cols: GRID_SIZE,
      objectives: normalizedObjectives,
      playerPool,
      maxPlayerPool: PLAYER_POOL_SIZE,
    },
  });
}

/* =========================================================
 * EXPORTS SOLO PARA TESTS
 * =======================================================
 *
 * Funciones puras del matcheo de logros, expuestas para
 * verificar con datos simulados la preservacion de
 * achievementId, el matcheo por achievementName/sourceTitle y
 * la exclusion de needsReview. No alteran ninguna logica.
 *
 * El hook limpia el cache de snapshot entre escenarios de test
 * con datos simulados distintos; no se usa en produccion.
 */

export { buildAchievementNameIndex, getPlayerAchievementMatches };

export function resetSnapshotCacheForTests() {
  cachedSnapshot = null;
  cachedSnapshotExpiresAt = 0;
  snapshotPromise = null;

  /* El snapshot de jugadores es COMPARTIDO con grid (S-O1):
     el reset de tests lo limpia tambien. */
  resetSharedPlayerSnapshotForTests();
}
