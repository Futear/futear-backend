import dotenv from "dotenv";
dotenv.config({ override: true });

import mongoose from "mongoose";
import Player from "./models/Player.js";
import Club from "./models/Club.js";
import NationalTeam from "./models/NationalTeam.js";

/* =========================================================
   CONFIG
========================================================= */

const MONGODB_URI = process.env.MONGODB_URI;

// Por seguridad, no escribe en la base salvo que esté habilitado.
const APPLY_POPULARITY = true;
// process.env.APPLY_POPULARITY === "true";

const TOP_LIMIT = 100;
const SCORE_MAX = 9000;

/*
  Pesos:
  - Reconocimiento histórico: 30%
  - Rendimiento:              25%
  - Relevancia de clubes:     15%
  - Selección nacional:       15%
  - Longevidad:               15%
*/

const WEIGHTS = {
  recognition: 0.3,
  performance: 0.25,
  clubs: 0.15,
  nationalTeam: 0.15,
  longevity: 0.15,
};

/*
  Los cuatro puestos históricos se reservan para estas leyendas.
  Sus puntuaciones son deliberadamente superiores al máximo
  calculado para los demás jugadores.

  Esto evita que las diferencias de cobertura estadística entre
  épocas alteren su posición.
*/

const HISTORICAL_TOP = [
  {
    names: ["lionel messi", "messi"],
    score: 10000,
  },
  {
    names: ["cristiano ronaldo", "cr7"],
    score: 9950,
  },
  {
    names: ["diego maradona", "maradona"],
    score: 9900,
  },
  {
    names: ["pele", "edson arantes do nascimento", "edson arantes"],
    score: 9850,
  },
];

/*
  Lista curada inicial de figuras históricas.
  No sustituye una base de reconocimiento completa: es una señal
  adicional para compensar estadísticas históricas incompletas.
*/

const RECOGNITION_TIERS = [
  {
    value: 1,
    names: [
      "ronaldo nazario",
      "ronaldo",
      "zinedine zidane",
      "ronaldinho",
      "johan cruyff",
      "alfredo di stefano",
      "franz beckenbauer",
      "ferenc puskas",
      "eusebio",
      "garrincha",
      "paolo maldini",
      "roberto baggio",
      "romario",
      "lev yashin",
      "george best",
      "michel platini",
      "gianluigi buffon",
      "xavi",
      "andres iniesta",
      "thierry henry",
      "kylian mbappe",
      "neymar",
      "luka modric",
      "robert lewandowski",
      "ronaldo de lima",
      "gerson",
      "zico",
      "bobby charlton",
      "marco van basten",
      "ruud gullit",
      "lothar matthaus",
      "didier drogba",
      "samuel eto'o",
      "andrea pirlo",
      "franco baresi",
      "cafu",
      "roberto carlos",
      "sergio ramos",
      "iker casillas",
      "wayne rooney",
      "david beckham",
      "francesco totti",
      "gabriel batistuta",
      "hugo sanchez",
      "thiago silva",
      "arjen robben",
      "frank rijkaard",
      "dennis bergkamp",
      "socrates",
      "kaka",
      "mario kempes",
      "teofilo cubillas",
      "just fontaine",
      "raymond kopa",
      "bobby moore",
      "dino zoff",
      "gheorghe hagi",
      "hristo stoichkov",
      "andriy shevchenko",
      "clarence seedorf",
      "patrick vieira",
      "luis figo",
      "raul",
      "karim benzema",
      "kevin de bruyne",
      "mohamed salah",
      "erling haaland",
      "virgil van dijk",
    ],
  },
  {
    value: 0.75,
    names: [
      "angel di maria",
      "sergio aguero",
      "carlos tevez",
      "juan roman riquelme",
      "riquelme",
      "hernan crespo",
      "javier zanetti",
      "diego simeone",
      "claudio caniggia",
      "daniel passarella",
      "osvaldo ardiles",
      "enzo francescoli",
      "ivan zamorano",
      "marcelo salas",
      "alexis sanchez",
      "arturo vidal",
      "carlos valderrama",
      "radamel falcao",
      "james rodriguez",
      "son heung-min",
      "park ji-sung",
      "hidetoshi nakata",
      "tim cahill",
      "didier deschamps",
      "frank lampard",
      "steven gerrard",
      "paul scholes",
      "ryan giggs",
      "peter schmeichel",
      "alan shearer",
      "ian rush",
      "gary lineker",
      "kenny dalglish",
      "patrick kluivert",
      "ruud van nistelrooy",
      "pavel nedved",
      "petr cech",
      "davor suker",
      "dejan savicevic",
      "dejan stankovic",
      "nemanja vidic",
      "zlatan ibrahimovic",
      "edinson cavani",
      "luis suarez",
      "sadio mane",
      "yaya toure",
      "jay-jay okocha",
      "roger milla",
      "abedi pele",
      "didier six",
    ],
  },
];

/* =========================================================
   NORMALIZATION
========================================================= */

function normalize(value) {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function getPlayerNames(player) {
  const fields = [
    player.name,
    player.fullName,
    player.shortName,
    player.displayName,
    player.playerName,
    player.knownName,
    player.nickname,
    player.slug,
  ];

  return [...new Set(fields.map(normalize).filter(Boolean))];
}

function getHistoricalTop(player) {
  const names = getPlayerNames(player);

  for (let i = 0; i < HISTORICAL_TOP.length; i++) {
    const entry = HISTORICAL_TOP[i];

    if (
      names.some((name) =>
        entry.names.some((alias) => normalize(alias) === name),
      )
    ) {
      return {
        position: i + 1,
        score: entry.score,
        label: entry.names[0],
      };
    }
  }

  return null;
}

function getRecognition(player) {
  const names = getPlayerNames(player);

  for (const tier of RECOGNITION_TIERS) {
    if (
      names.some((name) =>
        tier.names.some((alias) => normalize(alias) === name),
      )
    ) {
      return tier.value;
    }
  }

  return 0;
}

function num(value) {
  const result = Number(value);
  return Number.isFinite(result) && result > 0 ? result : 0;
}

function getId(value) {
  if (!value) return null;

  if (typeof value === "object" && value._id) {
    return String(value._id);
  }

  return String(value);
}

function getYear(value) {
  if (!value) return null;

  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.getUTCFullYear() : null;
  }

  const text = String(value);
  const match = text.match(/(?:19|20)\d{2}/);

  return match ? Number(match[0]) : null;
}

function getCareerYears(player) {
  const years = [];

  for (const entry of player.careerHistory ?? []) {
    const from = getYear(entry.fromDate);
    const to = getYear(entry.toDate);

    if (from) years.push(from);
    if (to) years.push(to);
  }

  const debut = getYear(player.debutDate);
  const retirement = getYear(player.retirementDate);

  if (debut) years.push(debut);
  if (retirement) years.push(retirement);

  if (years.length < 2) return 0;

  return Math.max(0, Math.min(50, Math.max(...years) - Math.min(...years)));
}

/* =========================================================
   NORMALIZATION OF METRICS
========================================================= */

/*
  Logarithmic scaling prevents a small group of extreme values
  from monopolizing the ranking.

  We use the observed maximum rather than P95 saturation, so
  high values continue to contribute to the score.
*/

function normalizeMetric(value, maxValue) {
  const v = num(value);
  const max = num(maxValue);

  if (v <= 0 || max <= 0) return 0;

  return Math.min(1, Math.log1p(v) / Math.log1p(max));
}

function percentileReference(players, getter, percentile = 0.95) {
  const values = players
    .map((player) => num(getter(player)))
    .filter((value) => value > 0)
    .sort((a, b) => a - b);

  if (!values.length) return 1;

  const index = Math.min(
    values.length - 1,
    Math.floor((values.length - 1) * percentile),
  );

  return values[index] || values[values.length - 1] || 1;
}

/* =========================================================
   TEAM RELEVANCE
========================================================= */

function buildTeamMap(teams) {
  return new Map(
    teams.map((team) => [
      String(team._id),
      {
        probability: Math.max(0, Math.min(1, num(team.probability))),
      },
    ]),
  );
}

function getClubRelevance(player, clubMap) {
  const evidence = new Map();

  for (const stat of player.clubStats ?? []) {
    const id = getId(stat.clubId);
    if (!id) continue;

    const appearances = num(stat.appearances);

    evidence.set(id, Math.max(evidence.get(id) ?? 0, appearances));
  }

  for (const entry of player.careerHistory ?? []) {
    const id = getId(entry.clubId);
    if (!id) continue;

    if (!evidence.has(id)) {
      evidence.set(id, 0);
    }
  }

  if (!evidence.size) return 0;

  let weightedSum = 0;
  let weightSum = 0;
  let maxRelevance = 0;

  for (const [id, appearances] of evidence) {
    const team = clubMap.get(id);
    if (!team) continue;

    const probability = team.probability;
    if (probability <= 0) continue;

    /*
      Appearances increase the reliability of the association,
      but cannot make a player infinitely more important.
    */
    const participation =
      appearances > 0
        ? Math.min(1, Math.log1p(appearances) / Math.log1p(250))
        : 0.25;

    const weight = 0.35 + participation * 0.65;

    weightedSum += probability * weight;
    weightSum += weight;
    maxRelevance = Math.max(maxRelevance, probability * weight);
  }

  if (!weightSum) return 0;

  const average = weightedSum / weightSum;

  // Combina promedio y mejor asociación sin sumar clubes sin límite.
  return Math.min(1, average * 0.75 + maxRelevance * 0.25);
}

function getNationalRelevance(player, nationalTeamMap) {
  let weightedSum = 0;
  let weightSum = 0;
  let maxRelevance = 0;

  for (const stat of player.nationalStats ?? []) {
    const id = getId(stat.nationalTeamId);
    if (!id) continue;

    const team = nationalTeamMap.get(id);
    if (!team || team.probability <= 0) continue;

    const appearances = num(stat.appearances);
    const participation =
      appearances > 0
        ? Math.min(1, Math.log1p(appearances) / Math.log1p(100))
        : 0.2;

    const weight = 0.35 + participation * 0.65;
    const relevance = team.probability * weight;

    weightedSum += relevance;
    weightSum += weight;
    maxRelevance = Math.max(maxRelevance, relevance);
  }

  if (!weightSum) return 0;

  return Math.min(1, (weightedSum / weightSum) * 0.75 + maxRelevance * 0.25);
}

/* =========================================================
   PLAYER PERFORMANCE
========================================================= */

function getPerformance(player, refs) {
  const totals = player.totals ?? {};

  const appearances = num(totals.appearances);
  const goals = num(totals.goals);
  const assists = num(totals.assists);

  const appearancesScore = normalizeMetric(appearances, refs.appearances);

  const goalsScore = normalizeMetric(goals, refs.goals);

  const assistsScore = normalizeMetric(assists, refs.assists);

  /*
    Appearances have the highest individual share.
    Goals and assists matter, but are not the only definition
    of a player's historical importance.
  */
  return appearancesScore * 0.4 + goalsScore * 0.35 + assistsScore * 0.25;
}

function getLongevity(player) {
  const years = getCareerYears(player);

  if (years <= 0) return 0;

  return Math.min(1, years / 22);
}

/* =========================================================
   MAIN
========================================================= */

async function main() {
  if (!MONGODB_URI) {
    throw new Error("Falta MONGODB_URI en el archivo .env");
  }

  await mongoose.connect(MONGODB_URI);

  console.log("\n==============================================");
  console.log(" FUTEAR — PLAYER POPULARITY");
  console.log("==============================================");
  console.log(
    APPLY_POPULARITY
      ? "MODO: APLICAR CAMBIOS EN MONGODB"
      : "MODO: DIAGNÓSTICO — NO SE MODIFICARÁ MONGODB",
  );

  const [players, clubs, nationalTeams] = await Promise.all([
    Player.find({}).lean(),
    Club.find({}).select("_id name probability").lean(),
    NationalTeam.find({}).select("_id name probability").lean(),
  ]);

  console.log(`\nJugadores: ${players.length}`);
  console.log(`Clubes: ${clubs.length}`);
  console.log(`Selecciones: ${nationalTeams.length}`);

  const clubMap = buildTeamMap(clubs);
  const nationalTeamMap = buildTeamMap(nationalTeams);

  const refs = {
    appearances: percentileReference(players, (p) => p.totals?.appearances),
    goals: percentileReference(players, (p) => p.totals?.goals),
    assists: percentileReference(players, (p) => p.totals?.assists),
  };

  console.log("\nReferencias estadísticas P95:");
  console.log(refs);

  const results = players.map((player) => {
    const historicTop = getHistoricalTop(player);

    const recognition = historicTop ? 1 : getRecognition(player);

    const performance = getPerformance(player, refs);
    const clubsScore = getClubRelevance(player, clubMap);
    const nationalScore = getNationalRelevance(player, nationalTeamMap);
    const longevity = getLongevity(player);

    const calculatedScore = Math.round(
      SCORE_MAX *
        (WEIGHTS.recognition * recognition +
          WEIGHTS.performance * performance +
          WEIGHTS.clubs * clubsScore +
          WEIGHTS.nationalTeam * nationalScore +
          WEIGHTS.longevity * longevity),
    );

    /*
      Las cuatro leyendas se ubican de forma determinista en los
      cuatro primeros puestos. Se reconocen por alias exactos
      normalizados, no por coincidencias parciales.
    */
    const popularity = historicTop
      ? historicTop.score
      : Math.min(SCORE_MAX, calculatedScore);

    return {
      _id: player._id,
      name:
        player.name ??
        player.fullName ??
        player.shortName ??
        player.displayName ??
        player.playerName ??
        "(sin nombre)",
      oldPopularity: num(player.popularity),
      popularity,
      historicPosition: historicTop?.position ?? null,
      recognition,
      performance,
      clubsScore,
      nationalScore,
      longevity,
      appearances: num(player.totals?.appearances),
      goals: num(player.totals?.goals),
      assists: num(player.totals?.assists),
    };
  });

  results.sort((a, b) => b.popularity - a.popularity);

  console.log("\n==============================================");
  console.log(` TOP ${TOP_LIMIT} — NUEVA POPULARIDAD`);
  console.log("==============================================");

  for (const [index, player] of results.slice(0, TOP_LIMIT).entries()) {
    const delta = player.popularity - player.oldPopularity;
    const sign = delta > 0 ? "+" : "";

    console.log(
      `${String(index + 1).padStart(3, " ")}. ` +
        `${player.name} | ` +
        `nueva: ${player.popularity} | ` +
        `anterior: ${player.oldPopularity} | ` +
        `cambio: ${sign}${delta}`,
    );
  }

  console.log("\n==============================================");
  console.log(" CONTROL DE LAS CUATRO LEYENDAS");
  console.log("==============================================");

  const topFour = results
    .filter((player) => player.historicPosition !== null)
    .sort((a, b) => a.historicPosition - b.historicPosition);

  for (const player of topFour) {
    console.log(
      `Puesto ${player.historicPosition}: ` +
        `${player.name} — ${player.popularity}`,
    );
  }

  if (topFour.length !== 4) {
    console.warn(
      "\nATENCIÓN: No se encontraron las cuatro identidades " +
        "históricas. Revisá los nombres de las fichas en MongoDB.",
    );
  }

  const oldTop = [...results]
    .sort((a, b) => b.oldPopularity - a.oldPopularity)
    .slice(0, TOP_LIMIT);

  const oldRank = new Map(
    oldTop.map((player, index) => [String(player._id), index + 1]),
  );

  console.log("\n==============================================");
  console.log(" MAYORES CAMBIOS ENTRE LOS TOP 100 ANTERIORES");
  console.log("==============================================");

  results
    .filter((player) => oldRank.has(String(player._id)))
    .map((player) => ({
      ...player,
      previousRank: oldRank.get(String(player._id)),
      newRank:
        results.findIndex((item) => String(item._id) === String(player._id)) +
        1,
    }))
    .sort((a, b) => {
      const deltaA = a.previousRank - a.newRank;
      const deltaB = b.previousRank - b.newRank;
      return deltaB - deltaA;
    })
    .slice(0, 20)
    .forEach((player) => {
      console.log(
        `${player.name}: #${player.previousRank} → #${player.newRank}`,
      );
    });

  if (!APPLY_POPULARITY) {
    console.log("\nDiagnóstico terminado. No se escribió ningún cambio.");
    console.log(
      "Si el ranking es correcto, ejecutá con APPLY_POPULARITY=true.",
    );
    return;
  }

  console.log("\nAplicando nuevas puntuaciones...");

  const operations = results.map((player) => ({
    updateOne: {
      filter: { _id: player._id },
      update: {
        $set: { popularity: player.popularity },
      },
    },
  }));

  let updated = 0;

  // Procesa en lotes para evitar operaciones masivas demasiado grandes.
  for (let i = 0; i < operations.length; i += 500) {
    const batch = operations.slice(i, i + 500);
    const response = await Player.bulkWrite(batch, {
      ordered: false,
    });

    updated += response.modifiedCount ?? 0;
  }

  console.log(`Actualización terminada. Documentos modificados: ${updated}`);
  console.log("No se modificó probability de clubes ni selecciones.");
}

main()
  .catch((error) => {
    console.error("\nError al actualizar popularidad:", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await mongoose.disconnect();
  });
