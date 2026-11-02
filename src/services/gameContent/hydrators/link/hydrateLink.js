import Player from "../../../../models/Player.js";

/* =========================================================
   HELPERS
========================================================= */

function normalizeId(value) {
  if (!value) {
    return null;
  }

  if (typeof value === "object" && value?._id) {
    return String(value._id);
  }

  return String(value);
}

/* =========================================================
   ENTITY PLAYER ID
========================================================= */

/**
 * Extrae el ID de una referencia:
 *
 * {
 *   type: "entity",
 *   entityType: "player",
 *   entityId: "..."
 * }
 */
function getPlayerEntityId(reference) {
  if (!reference) {
    return null;
  }

  if (
    reference?.type !== "entity" ||
    reference?.entityType !== "player" ||
    !reference?.entityId
  ) {
    return null;
  }

  return normalizeId(reference.entityId);
}

/* =========================================================
   NORMALIZE PLAYER
========================================================= */

function normalizePlayer({
  player,
  context,
  hydrationContext,
  fallbackId = null,
}) {
  if (!player) {
    return null;
  }

  const currentClub = resolveCurrentClub({
    player,
    hydrationContext,
  });

  const stats = resolveScopedStats({
    player,
    context,
    hydrationContext,
  });

  return {
    _id: player?._id?.toString?.() || String(fallbackId || ""),

    shortName:
      player?.shortName ||
      player?.name ||
      player?.displayName ||
      player?.fullName ||
      null,

    fullName:
      player?.fullName ||
      player?.shortName ||
      player?.name ||
      player?.displayName ||
      null,

    birthdate: player?.birthdate || null,

    retirementDate: resolveRetirementDate(player),

    deathDate: resolveDeathDate(player),

    profileImage:
      player?.profileImage || player?.image || player?.profileImageUrl || null,

    positions: hydratePositions(player),

    nationalities: hydrateNationalities({
      player,
      hydrationContext,
    }),

    currentClub,

    stats,
  };
}

/* =========================================================
   RETIREMENT DATE
========================================================= */

function resolveRetirementDate(player) {
  if (!player) {
    return null;
  }

  return (
    player?.retirementDate ||
    player?.retiredDate ||
    player?.retirementAt ||
    player?.retiredAt ||
    player?.dateOfRetirement ||
    null
  );
}

/* =========================================================
   DEATH DATE
========================================================= */

function resolveDeathDate(player) {
  if (!player) {
    return null;
  }

  return (
    player?.deathDate ||
    player?.dateOfDeath ||
    player?.diedAt ||
    player?.deceasedDate ||
    null
  );
}

/* =========================================================
   POSITIONS
========================================================= */

function hydratePositions(player) {
  if (!Array.isArray(player?.positions)) {
    return [];
  }

  return player.positions
    .map((position) => {
      if (typeof position === "string") {
        return position;
      }

      return {
        _id: position?._id || null,

        name:
          position?.name || position?.shortName || position?.position || null,
      };
    })
    .filter((position) => {
      if (typeof position === "string") {
        return Boolean(position);
      }

      return Boolean(position?.name);
    });
}

/* =========================================================
   NATIONALITIES
========================================================= */

function hydrateNationalities({ player }) {
  if (!Array.isArray(player?.nationalities)) {
    return [];
  }

  return player.nationalities
    .map((nationality) => {
      if (typeof nationality === "object") {
        return {
          _id: nationality?._id || null,

          name:
            nationality?.name ||
            nationality?.country ||
            nationality?.shortName ||
            null,

          code:
            nationality?.code ||
            nationality?.isoCode ||
            nationality?.iso2 ||
            null,

          flagImage:
            nationality?.flagImage ||
            nationality?.flag ||
            nationality?.flagUrl ||
            null,
        };
      }

      return {
        _id: null,
        name: nationality,
        code: null,
        flagImage: null,
      };
    })
    .filter((nationality) => Boolean(nationality?.name));
}

/* =========================================================
   CURRENT CLUB
========================================================= */

function resolveCurrentClub({ player, hydrationContext }) {
  const currentClubRef = player?.currentClub?.clubId;

  if (!currentClubRef) {
    return null;
  }

  /* =======================================================
     POPULATED
  ======================================================= */

  if (typeof currentClubRef === "object" && currentClubRef?._id) {
    return normalizeClub(currentClubRef);
  }

  /* =======================================================
     HYDRATION CONTEXT MAP
  ======================================================= */

  const club = hydrationContext?.clubsMap?.get(String(currentClubRef));

  if (!club) {
    return null;
  }

  return normalizeClub(club);
}

/* =========================================================
   NORMALIZE CLUB
========================================================= */

function normalizeClub(club) {
  if (!club) {
    return null;
  }

  return {
    _id: club?._id || null,

    name: club?.name || club?.shortName || null,

    shortName: club?.shortName || club?.name || null,

    logoUrl:
      club?.logoUrl || club?.logo || club?.shieldImage || club?.image || null,

    country: normalizeCountry(club?.country),
  };
}

/* =========================================================
   COUNTRY
========================================================= */

function normalizeCountry(country) {
  if (!country) {
    return null;
  }

  if (typeof country === "string") {
    return {
      _id: null,
      name: country,
      code: null,
      flagImage: null,
    };
  }

  return {
    _id: country?._id || null,

    name: country?.name || country?.country || country?.shortName || null,

    code: country?.code || country?.isoCode || country?.iso2 || null,

    flagImage: country?.flagImage || country?.flag || country?.flagUrl || null,
  };
}

/* =========================================================
   SCOPED STATS
========================================================= */

/**
 * Las estadísticas de Link siguen exactamente
 * la misma lógica que Career / WordlePlayer.
 *
 * global
 *   -> player.totals
 *
 * club
 *   -> player.clubStats por clubId
 *
 * competition
 *   -> player.competitionStats por competitionId
 *
 * country
 *   -> player.nationalStats por nationalTeamId
 *
 * IMPORTANTE:
 *
 * scopeId NO se utiliza para estadísticas.
 *
 * El ID real de la entidad viene de:
 *
 * hydrationContext.scopeEntityId
 */

function resolveScopedStats({ player, context, hydrationContext }) {
  /* =======================================================
     GLOBAL
  ======================================================= */

  if (context === "global") {
    return normalizeStats(player?.totals);
  }

  /* =======================================================
     REAL SCOPE ENTITY
  ======================================================= */

  const scopeEntityId = hydrationContext?.scopeEntityId;

  if (!scopeEntityId) {
    return emptyStats();
  }

  const entityId = String(scopeEntityId);

  /* =======================================================
     CLUB
  ======================================================= */

  if (context === "club") {
    const clubStats = player?.clubStats?.find(
      (stat) => String(stat?.clubId || "") === entityId,
    );

    return normalizeStats(clubStats);
  }

  /* =======================================================
     COMPETITION
  ======================================================= */

  if (context === "competition") {
    const competitionStats = player?.competitionStats?.find(
      (stat) => String(stat?.competitionId || "") === entityId,
    );

    return normalizeStats(competitionStats);
  }

  /* =======================================================
     NATIONAL TEAM
  ======================================================= */

  if (context === "country") {
    const nationalStats = player?.nationalStats?.find(
      (stat) => String(stat?.nationalTeamId || "") === entityId,
    );

    return normalizeStats(nationalStats);
  }

  /* =======================================================
     FALLBACK
  ======================================================= */

  return normalizeStats(player?.totals);
}

/* =========================================================
   NORMALIZE STATS
========================================================= */

function normalizeStats(stats) {
  return {
    goals: Number(stats?.goals ?? 0),

    appearances: Number(stats?.appearances ?? stats?.matches ?? 0),

    assists: Number(stats?.assists ?? 0),
  };
}

function emptyStats() {
  return {
    goals: 0,
    appearances: 0,
    assists: 0,
  };
}

/* =========================================================
   HYDRATE LINK
========================================================= */

/**
 * Link utiliza exclusivamente referencias entity.
 *
 * Content esperado:
 *
 * {
 *   type: "link",
 *
 *   targetPlayer: {
 *     type: "entity",
 *     entityType: "player",
 *     entityId: "..."
 *   },
 *
 *   linkedPlayers: [
 *     {
 *       type: "entity",
 *       entityType: "player",
 *       entityId: "..."
 *     },
 *     ...
 *   ]
 * }
 *
 * buildHydrationContext() detecta automáticamente
 * estas referencias mediante collectEntityReferences().
 */

export async function hydrateLink({
  content,
  context,
  scopeId,
  hydrationContext,
}) {
  if (!content) {
    return content;
  }

  /* =======================================================
     TARGET REFERENCE
  ======================================================= */

  const targetPlayerId = getPlayerEntityId(content.targetPlayer);

  /* =======================================================
     LINKED PLAYER REFERENCES
  ======================================================= */

  const linkedPlayerEntries = Array.isArray(content.linkedPlayers)
    ? content.linkedPlayers
    : [];

  const linkedPlayerIds = linkedPlayerEntries
    .map((reference) => getPlayerEntityId(reference))
    .filter(Boolean);

  /* =======================================================
     VALIDATION
  ======================================================= */

  if (!targetPlayerId) {
    console.error("[hydrateLink] Invalid target player entity reference", {
      targetPlayer: content.targetPlayer,
      context,
      scopeId,
    });

    return null;
  }

  if (linkedPlayerIds.length !== 5) {
    console.error("[hydrateLink] Invalid linked players count", {
      expected: 5,
      received: linkedPlayerIds.length,
      context,
      scopeId,
    });

    return null;
  }

  /* =======================================================
     ALL IDS
  ======================================================= */

  const allIds = [targetPlayerId, ...linkedPlayerIds];

  const uniqueIds = new Set(allIds);

  /* =======================================================
     TARGET CANNOT BE ONE OF THE CLUES
  ======================================================= */

  if (uniqueIds.size !== allIds.length) {
    console.error("[hydrateLink] Duplicate player references", {
      targetPlayerId,
      linkedPlayerIds,
    });

    return null;
  }

  /* =======================================================
     PLAYER MAP
  ======================================================= */

  let playersMap = hydrationContext?.playersMap || null;

  /* =======================================================
     FALLBACK QUERY
  =======================================================

     Normalmente playersMap siempre existe porque
     buildHydrationContext() detecta las referencias
     entity del payload.

     El fallback se mantiene para evitar romper
     llamadas antiguas a hydrateLink sin context.
  ======================================================= */

  if (!playersMap) {
    let players = [];

    try {
      players = await Player.find({
        _id: {
          $in: allIds,
        },
      })
        .select(
          `
          _id
          profileImage
          image
          profileImageUrl
          shortName
          name
          displayName
          fullName
          birthdate
          retirementDate
          retiredDate
          retirementAt
          retiredAt
          dateOfRetirement
          deathDate
          dateOfDeath
          diedAt
          deceasedDate
          positions
          nationalities
          currentClub
          totals
          clubStats
          competitionStats
          nationalStats
        `,
        )
        .populate({
          path: "currentClub.clubId",
          select: "name shortName logoUrl country",
        })
        .lean();
    } catch (error) {
      console.error("[hydrateLink] Failed to resolve players", {
        context,
        scopeId,
        playerIds: allIds,
        error,
      });

      return null;
    }

    playersMap = new Map(
      players.map((player) => [String(player?._id), player]),
    );
  }

  /* =======================================================
     TARGET
  ======================================================= */

  const targetPlayer = playersMap.get(targetPlayerId);

  if (!targetPlayer) {
    console.error("[hydrateLink] Target player not found", {
      targetPlayerId,
      context,
      scopeId,
      availablePlayerIds: [...playersMap.keys()],
    });

    return null;
  }

  /* =======================================================
     LINKED PLAYERS
  ======================================================= */

  const linkedPlayers = linkedPlayerIds
    .map((playerId) => {
      const player = playersMap.get(playerId);

      if (!player) {
        console.warn("[hydrateLink] Linked player not found", {
          playerId,
          context,
          scopeId,
        });

        return null;
      }

      return {
        _id: player?._id?.toString?.() || String(playerId),

        profileImage:
          player?.profileImage ||
          player?.image ||
          player?.profileImageUrl ||
          null,

        shortName:
          player?.shortName || player?.name || player?.fullName || null,

        fullName: player?.fullName || player?.shortName || player?.name || null,
      };
    })
    .filter(Boolean);

  /* =======================================================
     VALIDATION
  ======================================================= */

  if (linkedPlayers.length !== 5) {
    console.error("[hydrateLink] Could not resolve all clues", {
      expected: 5,
      received: linkedPlayers.length,
      linkedPlayerIds,
    });

    return null;
  }

  /* =======================================================
     TARGET PLAYER NORMALIZED
  ======================================================= */

  const targetPlayerNormalized = normalizePlayer({
    player: targetPlayer,
    context,
    hydrationContext,
    fallbackId: targetPlayerId,
  });

  /* =======================================================
     RESULT
  ======================================================= */

  return {
    ...content,

    type: "link",

    targetPlayer: targetPlayerNormalized,

    linkedPlayers,
  };
}
