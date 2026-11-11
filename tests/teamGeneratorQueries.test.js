/**
 * Tests de los optimizadores de consultas de los Team Builders
 * (team-elite / team-uefa / team-conmebol), SIN MongoDB real:
 * los statics de Mongoose se reemplazan por stubs que registran
 * cada consulta (filtro incluido) y simulan el comportamiento
 * del servidor (sort, $in, $lookup playersCheck).
 *
 * Reduccion de consultas comprobada con mocks:
 *
 *   ANTES (por juego):
 *     Competition.find x1
 *     Club.find        x ligas          <- eliminada
 *     Club.aggregate   x ligas
 *     Player.find      x clubes (<= 11) <- 1 con $in
 *     Coach.find       x clubes (<= 11) <- 1 con $in
 *
 *   DESPUES (por juego):
 *     Competition.find x1
 *     Club.aggregate   x ligas
 *     Player.find      x1 ($in)
 *     Coach.find       x1 ($in)
 *
 * La aleatoriedad se controla con Math.random fijo en CADA
 * test (restaurado en finally): en produccion no se altera.
 * Con random fijo, weightedShuffle ordena por peso descendente
 * y shuffle (Fisher-Yates) es determinista.
 */
import test from "node:test";
import assert from "node:assert/strict";

import Player from "../src/models/Player.js";
import Coach from "../src/models/Coach.js";
import Club from "../src/models/Club.js";
import Competition from "../src/models/Competition.js";

import {
  generateTeamEliteContent,
  generateTeamUefaContent,
  generateTeamConmebolContent,
} from "../src/services/gameContent/generators/team.js";

const competitionFindCalls = [];
const clubFindCalls = [];
const clubAggregateCalls = [];
const playerFindCalls = [];
const coachFindCalls = [];

let competitionResult = [];
let clubsByLeague = {};
let playersResult = [];
let coachesResult = [];

function fakeFindQuery(result) {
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

/* Simula el $lookup playersCheck del aggregate real: el test
   define por liga SOLO los clubes elegibles que el servidor
   devolveria (clubes con jugadores actuales). */
function installStubs() {
  competitionFindCalls.length = 0;
  clubFindCalls.length = 0;
  clubAggregateCalls.length = 0;
  playerFindCalls.length = 0;
  coachFindCalls.length = 0;

  competitionResult = [];
  clubsByLeague = {};
  playersResult = [];
  coachesResult = [];

  Competition.find = (filter) => {
    competitionFindCalls.push(filter);

    return fakeFindQuery(competitionResult);
  };

  /* El Club.find original YA NO se ejecuta: si algun camino
     volviera a usarla, el contador lo revela. */
  Club.find = (filter) => {
    clubFindCalls.push(filter);

    return fakeFindQuery([]);
  };

  Club.aggregate = (pipeline) => {
    clubAggregateCalls.push(pipeline);

    const match = pipeline[0].$match;
    const leagueId = String(match.leagueId);

    return Promise.resolve(clubsByLeague[leagueId] || []);
  };

  /* Simula el servidor: $in sobre currentClub.clubId y sort
     popularity: -1 GLOBAL (el mismo orden que recibira la
     consulta agrupada real). */
  Player.find = (filter) => {
    playerFindCalls.push(filter);

    const inIds = new Set(
      filter["currentClub.clubId"].$in.map((id) => String(id)),
    );

    const filtered = playersResult.filter((player) => {
      const clubId = player?.currentClub?.clubId;

      return clubId != null && inIds.has(String(clubId));
    });

    const sorted = filtered.sort(
      (a, b) => (b.popularity || 0) - (a.popularity || 0),
    );

    return fakeFindQuery(sorted);
  };

  /* Simula el servidor: $in sobre currentTeam.teamId y filtro
     de currentTeam.teamType. Los coaches con teamType distinto,
     teamId fuera del $in o sin currentTeam NO vuelven. */
  Coach.find = (filter) => {
    coachFindCalls.push(filter);

    const inIds = new Set(
      filter["currentTeam.teamId"].$in.map((id) => String(id)),
    );
    const teamType = filter["currentTeam.teamType"];

    const filtered = coachesResult.filter((coach) => {
      const teamId = coach?.currentTeam?.teamId;

      if (teamId == null) return false;

      return (
        inIds.has(String(teamId)) &&
        coach.currentTeam.teamType === teamType
      );
    });

    return fakeFindQuery(filtered);
  };
}

function withFixedRandom(run) {
  const originalRandom = Math.random;

  Math.random = () => 0.5;

  return Promise.resolve()
    .then(run)
    .finally(() => {
      Math.random = originalRandom;
    });
}

/* =========================================================
   DATOS DE PRUEBA (elite/uefa)
   ========================================================= */

const LEAGUES_ELITE = [
  {
    _id: "league-1",
    type: "league",
    scope: "club",
    confederation: "UEFA",
    probability: 0.9,
    country: { name: "España" },
  },
  {
    _id: "league-2",
    type: "league",
    scope: "club",
    confederation: "UEFA",
    probability: 0.85,
    country: { name: "Inglaterra" },
  },
];

/* club-a3 (probability 0.2) es INELEGIBLE: el $match real de
   probabilidad lo excluiria, asi que el stub (que simula el
   servidor) tampoco lo devuelve. */
const CLUBS_ELITE = {
  "league-1": [
    {
      _id: "club-a1",
      name: "Club A1",
      shortName: "A1",
      slug: "club-a1",
      logoUrl: "logo-a1",
      country: "ES",
      probability: 0.9,
      leagueId: "league-1",
    },
    {
      _id: "club-a2",
      name: "Club A2",
      shortName: "A2",
      slug: "club-a2",
      logoUrl: "logo-a2",
      country: "ES",
      probability: 0.8,
      leagueId: "league-1",
    },
  ],
  "league-2": [
    {
      _id: "club-b1",
      name: "Club B1",
      shortName: "B1",
      slug: "club-b1",
      logoUrl: "logo-b1",
      country: "EN",
      probability: 0.6,
      leagueId: "league-2",
    },
  ],
};

/* Orden global por popularidad desc con clubes INTERCALADOS:
   la agrupacion posterior debe preservar el orden por club
   (equivalente al sort popularity: -1 por club de antes).
   p4 es popular pero de OTRO club: el $in real lo excluye. */
const PLAYERS_ELITE = [
  { _id: "p1", fullName: "Player One", shortName: "P1", profileImage: "img1", currentClub: { clubId: "club-a1" }, positions: ["FW"], popularity: 90 },
  { _id: "p3", fullName: "Player Three", shortName: "P3", profileImage: "img3", currentClub: { clubId: "club-b1" }, positions: ["MF"], popularity: 80 },
  { _id: "p2", fullName: "Player Two", shortName: "P2", profileImage: "img2", currentClub: { clubId: "club-a1" }, positions: ["DF"], popularity: 70 },
  { _id: "p4", fullName: "Player Other", shortName: "P4", profileImage: "img4", currentClub: { clubId: "club-other" }, positions: ["GK"], popularity: 99 },
];

/* La relacion real coach<->club es currentTeam.teamId +
   currentTeam.teamType: "club" (campo dinamico del documento,
   visible por lean()). ch4 (teamType national), ch3 (club fuera
   de candidatos) y ch5 (sin currentTeam) NO pueden aparecer. */
const COACHES_ELITE = [
  { _id: "ch1", fullName: "Coach One", shortName: "C1", profileImage: "cimg1", currentTeam: { teamId: "club-a1", teamType: "club" } },
  { _id: "ch2", fullName: "Coach Two", shortName: "C2", profileImage: "cimg2", currentTeam: { teamId: "club-a1", teamType: "club" } },
  { _id: "ch4", fullName: "Coach National", shortName: "CN", profileImage: "cimg4", currentTeam: { teamId: "club-a1", teamType: "national" } },
  { _id: "ch3", fullName: "Coach Elsewhere", shortName: "CE", profileImage: "cimg3", currentTeam: { teamId: "club-zz", teamType: "club" } },
  { _id: "ch5", fullName: "Coach NoTeam", shortName: "CNT", profileImage: "cimg5", currentTeam: null },
];

/* =========================================================
   1. TEAM ELITE: CONSULTAS Y RESULTADO
   ========================================================= */

test("team-elite: 1 aggregate por liga, 1 Player.find ($in) y 1 Coach.find ($in); Club.find eliminada", async () => {
  installStubs();

  await withFixedRandom(async () => {
    competitionResult = LEAGUES_ELITE;
    clubsByLeague = CLUBS_ELITE;
    playersResult = PLAYERS_ELITE;
    coachesResult = COACHES_ELITE;

    const content = await generateTeamEliteContent({
      context: "global",
      scopeId: null,
    });

    /* --- Numero de consultas (antes: 1 find + 1 aggregate por
           liga, hasta 11 Player.find y hasta 11 Coach.find). --- */
    assert.equal(competitionFindCalls.length, 1);
    assert.deepEqual(competitionFindCalls[0], {
      type: "league",
      scope: "club",
      probability: { $gt: 0.8 },
    });
    assert.equal(clubFindCalls.length, 0, "Club.find eliminada");
    assert.equal(clubAggregateCalls.length, 2, "1 aggregate por liga");
    assert.equal(playerFindCalls.length, 1, "1 Player.find para TODOS los clubes");
    assert.equal(coachFindCalls.length, 1, "1 Coach.find para TODOS los candidatos");

    /* --- Filtros del aggregate por liga (equivalentes al find
           + aggregate previos). --- */
    const leagueIds = clubAggregateCalls.map((p) => String(p[0].$match.leagueId));

    /* Con Math.random fijo, las ligas van en orden de peso
       (probability ^ 1.5) descendente. */
    assert.deepEqual(leagueIds, ["league-1", "league-2"]);

    for (const pipeline of clubAggregateCalls) {
      assert.deepEqual(pipeline[0].$match.probability, { $gt: 0.3 });
      assert.equal(pipeline[1].$lookup.from, "players");
      assert.deepEqual(pipeline[2].$match, {
        "playersCheck.0": { $exists: true },
      });
      assert.deepEqual(pipeline[3].$project, {
        _id: 1,
        name: 1,
        shortName: 1,
        slug: 1,
        logoUrl: 1,
        country: 1,
        probability: 1,
        leagueId: 1,
      });
    }

    /* --- Player.find agrupado: $in con TODOS los clubes
           seleccionados (a1, a2, b1; club-a3 inelegible y
           club-other no existen como candidatos). --- */
    const playerFilter = playerFindCalls[0];

    assert.deepEqual(
      new Set(playerFilter["currentClub.clubId"].$in.map((id) => String(id))),
      new Set(["club-a1", "club-a2", "club-b1"]),
    );

    /* --- Coach.find agrupado: relacion real currentTeam.teamId
           + teamType "club", $in sobre los candidatos CON
           entrada (a1 y b1; a2 quedo sin entrada por no tener
           jugadores). --- */
    const coachFilter = coachFindCalls[0];

    assert.equal(coachFilter["currentTeam.teamType"], "club");
    assert.deepEqual(
      new Set(coachFilter["currentTeam.teamId"].$in.map((id) => String(id))),
      new Set(["club-a1", "club-b1"]),
    );

    /* --- Estructura del payload final. --- */
    assert.equal(content.type, "generated");
    assert.equal(content.gameType, "team-elite");
    assert.equal(content.context, "global");
    assert.equal(content.scopeId, null);
    assert.ok(typeof content.generatedAt === "number");
    assert.ok(String(content.seed).startsWith("global-global-team-elite-"));

    const clubEntries = content.payload.entries.filter(
      (entry) => entry.type === "club",
    );
    const coachEntries = content.payload.entries.filter(
      (entry) => entry.type === "coach",
    );

    assert.equal(clubEntries.length, 2, "club-a2 sin jugadores: sin entrada");
    assert.ok(
      !clubEntries.some((entry) => String(entry.club._id) === "club-a3"),
      "club inelegible ausente",
    );

    /* --- Agrupacion de jugadores por club + orden de
           popularidad descendente por club (p1 90, p2 70 en a1;
           p3 80 en b1). p4 (99, de club-other) excluido. --- */
    const a1Entry = clubEntries.find(
      (entry) => String(entry.club._id) === "club-a1",
    );

    assert.equal(a1Entry.probability, 0.9);
    assert.equal(a1Entry.competitionProbability, 0.9);
    assert.deepEqual(
      a1Entry.answers.map((player) => player._id),
      ["p1", "p2"],
    );
    assert.equal(a1Entry.answers[0].type, "player");
    assert.equal(a1Entry.answers[0].fullName, "Player One");
    assert.deepEqual(a1Entry.answers[0].positions, ["FW"]);
    assert.equal(a1Entry.answers[0].popularity, 90);
    assert.deepEqual(a1Entry.answers[0].currentClub, { clubId: "club-a1" });

    const b1Entry = clubEntries.find(
      (entry) => String(entry.club._id) === "club-b1",
    );

    assert.equal(b1Entry.probability, 0.6);
    assert.equal(b1Entry.competitionProbability, 0.85);
    assert.deepEqual(
      b1Entry.answers.map((player) => player._id),
      ["p3"],
    );

    /* --- Seleccion de entrenadores: solo el primer club del
           orden ponderado CON entrenadores recibe la entrada;
           ch4 (national), ch3 (club-zz) y ch5 (null) fuera. --- */
    assert.equal(coachEntries.length, 1);
    assert.equal(String(coachEntries[0].club._id), "club-a1");
    assert.equal(coachEntries[0].probability, 0.9);
    assert.equal(coachEntries[0].competitionProbability, 0.9);
    assert.deepEqual(
      coachEntries[0].answers.map((coach) => coach._id),
      ["ch1", "ch2"],
    );
    assert.equal(coachEntries[0].answers[0].type, "coach");
    assert.deepEqual(coachEntries[0].answers[0].currentTeam, {
      teamId: "club-a1",
      teamType: "club",
    });
  });
  /* Math.random queda restaurado por el finally de
     withFixedRandom (misma referencia original). */
});

/* =========================================================
   2. TEAM UEFA: FILTRO DE CONFEDERACION
   ========================================================= */

test("team-uefa: Competition.find filtra confederation UEFA y cada liga mantiene su aggregate", async () => {
  installStubs();

  await withFixedRandom(async () => {
    competitionResult = [LEAGUES_ELITE[0]];
    clubsByLeague = { "league-1": [CLUBS_ELITE["league-1"][0]] };
    playersResult = [PLAYERS_ELITE[0]];
    coachesResult = [];

    const content = await generateTeamUefaContent({
      context: "global",
      scopeId: null,
    });

    assert.deepEqual(competitionFindCalls[0], {
      type: "league",
      scope: "club",
      confederation: "UEFA",
      probability: { $gt: 0.8 },
    });
    assert.equal(content.gameType, "team-uefa");
    assert.equal(clubFindCalls.length, 0);
    assert.equal(clubAggregateCalls.length, 1);
    assert.equal(playerFindCalls.length, 1);
    assert.equal(coachFindCalls.length, 1);

    const clubEntries = content.payload.entries.filter(
      (entry) => entry.type === "club",
    );

    assert.equal(clubEntries.length, 1);
    assert.deepEqual(
      clubEntries[0].answers.map((player) => player._id),
      ["p1"],
    );
    assert.equal(
      content.payload.entries.some((entry) => entry.type === "coach"),
      false,
      "sin coaches disponibles: solo entradas de club",
    );
  });
});

/* =========================================================
   3. TEAM CONMEBOL: MIN PROBABILITY POR PAIS ($gte) Y CONTADORES
   ========================================================= */

const LEAGUES_CONMEBOL = [
  {
    _id: "league-ar",
    type: "league",
    scope: "club",
    confederation: "CONMEBOL",
    probability: 0.9,
    country: { name: "Argentina" },
  },
  {
    _id: "league-br",
    type: "league",
    scope: "club",
    confederation: "CONMEBOL",
    probability: 0.6,
    country: { name: "Brasil" },
  },
  {
    _id: "league-cl",
    type: "league",
    scope: "club",
    confederation: "CONMEBOL",
    probability: 0.5,
    country: { name: "Chile" },
  },
];

const CLUBS_CONMEBOL = {
  "league-ar": [
    { _id: "club-ar1", name: "Club AR1", shortName: "AR1", slug: "club-ar1", logoUrl: "logo-ar1", country: "AR", probability: 0.7, leagueId: "league-ar" },
  ],
  "league-br": [
    { _id: "club-br1", name: "Club BR1", shortName: "BR1", slug: "club-br1", logoUrl: "logo-br1", country: "BR", probability: 0.5, leagueId: "league-br" },
  ],
  "league-cl": [
    { _id: "club-cl1", name: "Club CL1", shortName: "CL1", slug: "club-cl1", logoUrl: "logo-cl1", country: "CL", probability: 0.4, leagueId: "league-cl" },
  ],
};

const PLAYERS_CONMEBOL = [
  { _id: "cp1", fullName: "CPlayer One", shortName: "CP1", profileImage: "cimg1", currentClub: { clubId: "club-ar1" }, positions: ["FW"], popularity: 50 },
  { _id: "cp2", fullName: "CPlayer Two", shortName: "CP2", profileImage: "cimg2", currentClub: { clubId: "club-br1" }, positions: ["MF"], popularity: 30 },
];

test("team-conmebol: minProbability por pais ($gte) intacto, 1 Player.find y 1 Coach.find", async () => {
  installStubs();

  await withFixedRandom(async () => {
    competitionResult = LEAGUES_CONMEBOL;
    clubsByLeague = CLUBS_CONMEBOL;
    playersResult = PLAYERS_CONMEBOL;
    coachesResult = [];

    const content = await generateTeamConmebolContent({
      context: "global",
      scopeId: null,
    });

    assert.deepEqual(competitionFindCalls[0], {
      type: "league",
      scope: "club",
      confederation: "CONMEBOL",
      probability: { $gt: 0 },
    });

    /* Orden de ligas por peso con random fijo: AR (0.9), BR
       (0.6), CL (0.5). Minimos originales por pais: Argentina
       0.8-0.15, Brasil/Chile 0.5-0.15 (comparados con tolerancia
       por redondeo binario). */
    const leagueIds = clubAggregateCalls.map((p) => String(p[0].$match.leagueId));

    assert.deepEqual(leagueIds, ["league-ar", "league-br", "league-cl"]);

    const expectedMins = [0.65, 0.35, 0.35];

    clubAggregateCalls.forEach((pipeline, index) => {
      const gte = pipeline[0].$match.probability.$gte;

      assert.ok(
        Math.abs(gte - expectedMins[index]) < 1e-9,
        `minProbability de liga ${leagueIds[index]}: ${gte}`,
      );
      assert.equal(pipeline[1].$lookup.from, "players");
    });

    assert.equal(clubFindCalls.length, 0);
    assert.equal(playerFindCalls.length, 1);
    assert.equal(coachFindCalls.length, 1);

    const content_clubEntries = content.payload.entries.filter(
      (entry) => entry.type === "club",
    );

    assert.equal(content.gameType, "team-conmebol");
    assert.equal(content_clubEntries.length, 2, "club-cl1 sin jugadores: sin entrada");
    assert.deepEqual(
      content_clubEntries.map((entry) => String(entry.club._id)).sort(),
      ["club-ar1", "club-br1"],
    );
    assert.equal(
      content_clubEntries.find((entry) => String(entry.club._id) === "club-ar1")
        .competitionProbability,
      0.9,
    );
    assert.equal(
      content.payload.entries.some((entry) => entry.type === "coach"),
      false,
      "sin entrenadores disponibles: sin entrada coach",
    );
  });
});

/* =========================================================
   4. SIN LIGAS: CONTENIDO VACIO SIN CONSULTAS POSTERIORES
   ========================================================= */

test("team-elite sin ligas: contenido vacio no-leagues y cero consultas de clubes/jugadores/coaches", async () => {
  installStubs();

  await withFixedRandom(async () => {
    competitionResult = [];

    const content = await generateTeamEliteContent({
      context: "global",
      scopeId: null,
    });

    assert.equal(content.gameType, "team-elite");
    assert.ok(String(content.seed).includes("no-leagues"));
    assert.deepEqual(content.payload.entries, []);
    assert.equal(clubFindCalls.length, 0);
    assert.equal(clubAggregateCalls.length, 0);
    assert.equal(playerFindCalls.length, 0);
    assert.equal(coachFindCalls.length, 0);
  });
});

/* =========================================================
   5. LIGAS SIN CLUBES CON JUGADORES: VACIO no-clubs
   ========================================================= */

test("team-conmebol con ligas pero sin clubes con jugadores: vacio no-clubs sin Player/Coach.find", async () => {
  installStubs();

  await withFixedRandom(async () => {
    competitionResult = LEAGUES_CONMEBOL;
    clubsByLeague = {};
    playersResult = PLAYERS_CONMEBOL;

    const content = await generateTeamConmebolContent({
      context: "global",
      scopeId: null,
    });

    assert.ok(String(content.seed).includes("no-clubs"));
    assert.deepEqual(content.payload.entries, []);
    assert.equal(clubFindCalls.length, 0);
    assert.equal(clubAggregateCalls.length, 3, "una consulta por liga evaluada");
    assert.equal(playerFindCalls.length, 0);
    assert.equal(coachFindCalls.length, 0);
  });
});

/* =========================================================
   6. CLUBES SELECCIONADOS SIN JUGADORES EN EL $IN: VACIO
      no-valid-entries (comportamiento original preservado)
   ========================================================= */

test("team-conmebol: clubes seleccionados sin jugadores en Player.find -> vacio no-valid-entries", async () => {
  installStubs();

  await withFixedRandom(async () => {
    competitionResult = [LEAGUES_CONMEBOL[0]];
    clubsByLeague = CLUBS_CONMEBOL;
    playersResult = [];
    coachesResult = COACHES_ELITE;

    const content = await generateTeamConmebolContent({
      context: "global",
      scopeId: null,
    });

    assert.ok(String(content.seed).includes("no-valid-entries"));
    assert.deepEqual(content.payload.entries, []);
    assert.equal(playerFindCalls.length, 1);
    assert.equal(coachFindCalls.length, 0, "sin club entries: sin Coach.find");
  });
});

/* =========================================================
   7. ESTRUCTURA DEL PAYLOAD: ENTRADAS Y FORMA FINAL
   ========================================================= */

test("estructura del payload: entrada de club con forma estable y answers por club", async () => {
  installStubs();

  await withFixedRandom(async () => {
    competitionResult = [LEAGUES_ELITE[0]];
    clubsByLeague = CLUBS_ELITE;
    playersResult = PLAYERS_ELITE;
    coachesResult = [COACHES_ELITE[0]];

    const content = await generateTeamEliteContent({
      context: "global",
      scopeId: "scope-123",
    });

    assert.equal(content.scopeId, "scope-123");

    const clubEntry = content.payload.entries.find(
      (entry) => entry.type === "club",
    );

    assert.deepEqual(Object.keys(clubEntry).sort(), [
      "answers",
      "club",
      "competitionProbability",
      "probability",
      "type",
    ]);
    assert.deepEqual(Object.keys(clubEntry.club).sort(), [
      "_id",
      "country",
      "logoUrl",
      "name",
      "shortName",
      "slug",
    ]);

    const coachEntry = content.payload.entries.find(
      (entry) => entry.type === "coach",
    );

    assert.ok(coachEntry, "entrada coach presente");
    assert.deepEqual(Object.keys(coachEntry).sort(), [
      "answers",
      "club",
      "competitionProbability",
      "probability",
      "type",
    ]);
    assert.deepEqual(Object.keys(coachEntry.answers[0]).sort(), [
      "_id",
      "currentTeam",
      "fullName",
      "profileImage",
      "shortName",
      "type",
    ]);
  });
});
