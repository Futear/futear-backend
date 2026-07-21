import Player from "../../../models/Player.js";
import Club from "../../../models/Club.js";
import Shirt from "../../../models/Shirt.js";
import Competition from "../../../models/Competition.js";
import NationalTeam from "../../../models/NationalTeam.js";

export async function buildHydrationContext(contents = []) {
  const playerIds = new Set();
  const clubIds = new Set();
  const shirtIds = new Set();
  const nationalIds = new Set();

  for (const item of contents) {
    const payload = item?.payload || item;

    if (!payload) continue;

    if (payload.playerId) {
      playerIds.add(String(payload.playerId));
    }

    if (payload.clubId) {
      clubIds.add(String(payload.clubId));
    }

    if (payload.shirtId) {
      shirtIds.add(String(payload.shirtId));
    }

    if (payload.nationalTeamId) {
      nationalIds.add(String(payload.nationalTeamId));
    }
  }

  const [players, shirts] = await Promise.all([
    playerIds.size
      ? Player.find({
          _id: {
            $in: [...playerIds],
          },
        })
          .populate({
            path: "currentClub.clubId",
            select: "name shortName logoUrl country",
          })
          .lean()
      : [],

    shirtIds.size
      ? Shirt.find({
          _id: {
            $in: [...shirtIds],
          },
        }).lean()
      : [],
  ]);

  const competitionIds = new Set();

  for (const shirt of shirts) {
    if (shirt.ownerType === "club" && shirt.ownerId) {
      clubIds.add(String(shirt.ownerId));
    }

    if (shirt.ownerType === "nationalTeam" && shirt.ownerId) {
      nationalIds.add(String(shirt.ownerId));
    }

    const competitionId = shirt?.competitionsUsed?.[0]?.competitionId;

    if (competitionId) {
      competitionIds.add(String(competitionId));
    }
  }

  const [clubs, nationalTeams, competitions] = await Promise.all([
    clubIds.size
      ? Club.find({
          _id: {
            $in: [...clubIds],
          },
        }).lean()
      : [],

    nationalIds.size
      ? NationalTeam.find({
          _id: {
            $in: [...nationalIds],
          },
        }).lean()
      : [],

    competitionIds.size
      ? Competition.find({
          _id: {
            $in: [...competitionIds],
          },
        }).lean()
      : [],
  ]);

  return {
    playersMap: new Map(players.map((item) => [String(item._id), item])),

    clubsMap: new Map(clubs.map((item) => [String(item._id), item])),

    shirtsMap: new Map(shirts.map((item) => [String(item._id), item])),

    nationalTeamsMap: new Map(
      nationalTeams.map((item) => [String(item._id), item]),
    ),

    competitionsMap: new Map(
      competitions.map((item) => [String(item._id), item]),
    ),
  };
}
