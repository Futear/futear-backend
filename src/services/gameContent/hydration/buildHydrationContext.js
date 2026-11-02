import Player from "../../../models/Player.js";
import Club from "../../../models/Club.js";
import Shirt from "../../../models/Shirt.js";
import Competition from "../../../models/Competition.js";
import NationalTeam from "../../../models/NationalTeam.js";
import Coach from "../../../models/Coach.js";

/* =========================================================
   ENTITY REFERENCE SCANNER
========================================================= */

/**
 * Busca recursivamente referencias del tipo:
 *
 * {
 *   type: "entity",
 *   entityType: "player",
 *   entityId: "..."
 * }
 *
 * dentro de cualquier payload.
 */
function collectEntityReferences(
  value,
  { playerIds, clubIds, competitionIds, coachIds, nationalIds, shirtIds },
) {
  if (!value) {
    return;
  }

  /* =========================
     ARRAYS
  ========================= */

  if (Array.isArray(value)) {
    for (const item of value) {
      collectEntityReferences(item, {
        playerIds,
        clubIds,
        competitionIds,
        coachIds,
        nationalIds,
        shirtIds,
      });
    }

    return;
  }

  /* =========================
     OBJECTS
  ========================= */

  if (typeof value !== "object") {
    return;
  }

  /* =========================
     ENTITY REFERENCE
  ========================= */

  if (value.type === "entity" && value.entityType && value.entityId) {
    const entityId = String(value.entityId);
    const entityType = String(value.entityType);

    switch (entityType) {
      case "player":
        playerIds.add(entityId);
        break;

      case "club":
        clubIds.add(entityId);
        break;

      case "competition":
        competitionIds.add(entityId);
        break;

      case "coach":
        coachIds.add(entityId);
        break;

      case "nationalTeam":
        nationalIds.add(entityId);
        break;

      case "shirt":
        shirtIds.add(entityId);
        break;

      default:
        break;
    }
  }

  /* =========================
     RECURSIVE SCAN
  ========================= */

  for (const child of Object.values(value)) {
    collectEntityReferences(child, {
      playerIds,
      clubIds,
      competitionIds,
      coachIds,
      nationalIds,
      shirtIds,
    });
  }
}

/* =========================================================
   SAFE ID
========================================================= */

function normalizeId(value) {
  if (!value) {
    return null;
  }

  if (typeof value === "object" && value._id) {
    return String(value._id);
  }

  return String(value);
}

/* =========================================================
   SCOPE ENTITY ID
========================================================= */

/**
 * Obtiene el entityId real desde los GameContents.
 *
 * Todos los contents procesados en un mismo hydration batch
 * deberían pertenecer al mismo scope.
 *
 * Si encontramos IDs diferentes, no elegimos uno arbitrariamente.
 */
function resolveScopeEntityId(contents) {
  const entityIds = new Set();

  for (const item of contents) {
    if (item?.scopeEntityId) {
      entityIds.add(String(item.scopeEntityId));
    }
  }

  if (entityIds.size === 0) {
    return null;
  }

  if (entityIds.size > 1) {
    throw new Error(
      `GameContent hydration recibió múltiples scopeEntityId: ${[
        ...entityIds,
      ].join(", ")}`,
    );
  }

  return [...entityIds][0];
}

/* =========================================================
   HYDRATION CONTEXT
========================================================= */

export async function buildHydrationContext(contents = []) {
  const playerIds = new Set();
  const clubIds = new Set();
  const competitionIds = new Set();
  const coachIds = new Set();
  const nationalIds = new Set();
  const shirtIds = new Set();

  /* =======================================================
     0. SCOPE ENTITY
  ======================================================= */

  const scopeEntityId = resolveScopeEntityId(contents);

  /* =======================================================
     1. SCAN ALL CONTENTS RECURSIVELY
  ======================================================= */

  for (const item of contents) {
    const payload = item?.payload || item;

    if (!payload) {
      continue;
    }

    /* -----------------------------------------
       Legacy / direct IDs
    ----------------------------------------- */

    if (payload.playerId) {
      playerIds.add(normalizeId(payload.playerId));
    }

    if (payload.clubId) {
      clubIds.add(normalizeId(payload.clubId));
    }

    if (payload.competitionId) {
      competitionIds.add(normalizeId(payload.competitionId));
    }

    if (payload.coachId) {
      coachIds.add(normalizeId(payload.coachId));
    }

    if (payload.nationalTeamId) {
      nationalIds.add(normalizeId(payload.nationalTeamId));
    }

    if (payload.shirtId) {
      shirtIds.add(normalizeId(payload.shirtId));
    }

    /* -----------------------------------------
       Recursive entity references
    ----------------------------------------- */

    collectEntityReferences(payload, {
      playerIds,
      clubIds,
      competitionIds,
      coachIds,
      nationalIds,
      shirtIds,
    });
  }

  /* =======================================================
     2. PLAYERS + SHIRTS
  ======================================================= */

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

  /* =======================================================
     3. REFERENCES DISCOVERED INSIDE PLAYERS
  ======================================================= */

  for (const player of players) {
    /* -----------------------------------------
       Current club
    ----------------------------------------- */

    const currentClubId =
      player?.currentClub?.clubId?._id || player?.currentClub?.clubId;

    if (currentClubId) {
      clubIds.add(normalizeId(currentClubId));
    }

    /* -----------------------------------------
       Current league
    ----------------------------------------- */

    if (player?.currentClub?.leagueId) {
      competitionIds.add(normalizeId(player.currentClub.leagueId));
    }

    /* -----------------------------------------
       Career history
    ----------------------------------------- */

    for (const career of player?.careerHistory || []) {
      if (career?.clubId) {
        clubIds.add(normalizeId(career.clubId));
      }

      if (career?.leagueId) {
        competitionIds.add(normalizeId(career.leagueId));
      }
    }

    /* -----------------------------------------
       Club stats
    ----------------------------------------- */

    for (const stat of player?.clubStats || []) {
      if (stat?.clubId) {
        clubIds.add(normalizeId(stat.clubId));
      }
    }

    /* -----------------------------------------
       National stats
    ----------------------------------------- */

    for (const stat of player?.nationalStats || []) {
      if (stat?.nationalTeamId) {
        nationalIds.add(normalizeId(stat.nationalTeamId));
      }
    }

    /* -----------------------------------------
       Competition stats
    ----------------------------------------- */

    for (const stat of player?.competitionStats || []) {
      if (stat?.competitionId) {
        competitionIds.add(normalizeId(stat.competitionId));
      }
    }

    /* -----------------------------------------
       Titles
    ----------------------------------------- */

    for (const title of player?.titles || []) {
      if (title?.competitionId) {
        competitionIds.add(normalizeId(title.competitionId));
      }
    }
  }

  /* =======================================================
     4. REFERENCES DISCOVERED INSIDE SHIRTS
  ======================================================= */

  for (const shirt of shirts) {
    if (shirt.ownerType === "club" && shirt.ownerId) {
      clubIds.add(normalizeId(shirt.ownerId));
    }

    if (shirt.ownerType === "nationalTeam" && shirt.ownerId) {
      nationalIds.add(normalizeId(shirt.ownerId));
    }

    for (const competition of shirt?.competitionsUsed || []) {
      if (competition?.competitionId) {
        competitionIds.add(normalizeId(competition.competitionId));
      }
    }
  }

  /* =======================================================
     5. CLUBS
  ======================================================= */

  const clubs = clubIds.size
    ? await Club.find({
        _id: {
          $in: [...clubIds],
        },
      }).lean()
    : [];

  /* =======================================================
     6. REFERENCES DISCOVERED INSIDE CLUBS
  ======================================================= */

  for (const club of clubs) {
    if (club?.leagueId) {
      competitionIds.add(normalizeId(club.leagueId));
    }

    if (club?.coachId) {
      coachIds.add(normalizeId(club.coachId));
    }
  }

  /* =======================================================
     7. NATIONAL TEAMS
  ======================================================= */

  const nationalTeams = nationalIds.size
    ? await NationalTeam.find({
        _id: {
          $in: [...nationalIds],
        },
      }).lean()
    : [];

  /* =======================================================
     8. REFERENCES DISCOVERED INSIDE NATIONAL TEAMS
  ======================================================= */

  for (const nationalTeam of nationalTeams) {
    if (nationalTeam?.coachId) {
      coachIds.add(normalizeId(nationalTeam.coachId));
    }

    for (const title of nationalTeam?.titles || []) {
      if (title?.competitionId) {
        competitionIds.add(normalizeId(title.competitionId));
      }
    }
  }

  /* =======================================================
     9. COMPETITIONS
  ======================================================= */

  const competitions = competitionIds.size
    ? await Competition.find({
        _id: {
          $in: [...competitionIds],
        },
      }).lean()
    : [];

  /* =======================================================
     10. COACHES
  ======================================================= */

  const coaches = coachIds.size
    ? await Coach.find({
        _id: {
          $in: [...coachIds],
        },
      }).lean()
    : [];

  /* =======================================================
     11. MAPS
  ======================================================= */

  return {
    /*
     * ESTE es el ID real de Club/Competition/NationalTeam.
     *
     * Los hydrators scoped utilizan este valor.
     */
    scopeEntityId,

    playersMap: new Map(players.map((item) => [String(item._id), item])),

    clubsMap: new Map(clubs.map((item) => [String(item._id), item])),

    shirtsMap: new Map(shirts.map((item) => [String(item._id), item])),

    nationalTeamsMap: new Map(
      nationalTeams.map((item) => [String(item._id), item]),
    ),

    competitionsMap: new Map(
      competitions.map((item) => [String(item._id), item]),
    ),

    coachesMap: new Map(coaches.map((item) => [String(item._id), item])),
  };
}
