import test from "node:test";
import assert from "node:assert/strict";
import { hydrateOrderCareer } from "../src/services/gameContent/hydrators/orderCareer/hydrateOrderCareer.js";

// Datos simulados con campos y estructura reales; NO consulta MongoDB.
const SCOPE_ID = "68429af7587b60bfbe49342b";
const PLAYER_ID = "6867f7d217f8dae18effd56a";
const OTHER_CLUB_IDS = ["club-2", "club-3", "club-4", "club-5"];
const CLUB_IDS = [OTHER_CLUB_IDS[0], SCOPE_ID, ...OTHER_CLUB_IDS.slice(1)];
const DATES = ["2015-01-01", "2017-01-01", "2019-01-01", "2021-01-01", "2023-01-01"];

function fixture({ withImages = true } = {}) {
  const history = CLUB_IDS.map((clubId, i) => ({
    clubId,
    fromDate: `${DATES[i]}T00:00:00.000Z`,
    toDate: i === CLUB_IDS.length - 1 ? null : `${Number(DATES[i].slice(0,4)) + 1}-12-31T00:00:00.000Z`,
  }));
  const player = {
    _id: PLAYER_ID,
    shortName: "Futbolista QA",
    profileImage: withImages ? "https://assets.example.test/players/qa.png" : null,
    careerHistory: history,
  };
  const clubsMap = new Map(CLUB_IDS.map((id, i) => [id, {
    _id: id,
    name: i === 1 ? "San Lorenzo" : `Club QA ${i + 1}`,
    logoUrl: withImages ? `https://assets.example.test/clubs/${i + 1}.png` : null,
  }]));
  return {
    content: { playerId: PLAYER_ID, careerHistory: [...history].reverse() },
    context: "club",
    hydrationContext: {
      playersMap: new Map([[PLAYER_ID, player]]),
      clubsMap,
      scopeEntityId: SCOPE_ID,
    },
  };
}

function assertFrontendContract(result) {
  assert.equal(result?.type, "order-career");
  assert.ok(result?.player?._id);
  assert.ok(result?.player?.shortName);
  assert.ok(Array.isArray(result?.stages));
  assert.ok(result.stages.length >= 4 && result.stages.length <= 7);
  assert.equal(new Set(result.stages.map((s) => s.stageId)).size, result.stages.length);
  for (const stage of result.stages) {
    assert.equal(typeof stage.stageId, "string");
    assert.ok(stage.clubId);
    assert.ok(stage.clubName);
    assert.ok(Number.isFinite(Date.parse(stage.fromDate)));
  }
}

test("contrato real: hidrata jugador, cinco clubes e imágenes sin BD", async () => {
  const result = await hydrateOrderCareer(fixture());
  assertFrontendContract(result);
  assert.equal(result.player.profileImage, "https://assets.example.test/players/qa.png");
  assert.ok(result.stages.every((stage) => stage.logoUrl?.startsWith("https://assets.example.test/clubs/")));
  assert.ok(result.stages.some((stage) => stage.clubId === SCOPE_ID));
  assert.deepEqual(result.stages.map((stage) => stage.clubId), CLUB_IDS);
});

test("las etapas tienen fechas ordenadas y la última está abierta", async () => {
  const result = await hydrateOrderCareer(fixture());
  assertFrontendContract(result);
  for (let i = 1; i < result.stages.length; i++) {
    assert.ok(Date.parse(result.stages[i - 1].fromDate) < Date.parse(result.stages[i].fromDate));
  }
  assert.equal(result.stages.at(-1).toDate, null);
});

test("sin imágenes reales mantiene el contrato, pero muestra placeholders", async () => {
  const result = await hydrateOrderCareer(fixture({ withImages: false }));
  assertFrontendContract(result);
  assert.equal(result.player.profileImage, null);
  assert.ok(result.stages.every((stage) => stage.logoUrl == null));
});

test("identidad de scope ausente impide publicar contenido del club", async () => {
  const sample = fixture();
  sample.hydrationContext.scopeEntityId = null;
  assert.equal(await hydrateOrderCareer(sample), null);
});

test("historial manual de dos clubes se rechaza aunque el jugador tenga cinco", async () => {
  const sample = fixture();
  sample.content.careerHistory = sample.content.careerHistory.slice(0, 2);
  assert.equal(await hydrateOrderCareer(sample), null);
});
