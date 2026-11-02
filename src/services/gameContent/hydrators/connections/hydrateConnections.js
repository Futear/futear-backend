import Player from "../../../../models/Player.js";

/**
 * Hydrator de Connections
 *
 * GameContent guarda únicamente referencias:
 *
 * players:
 * [
 *   { playerId: "..." }
 * ]
 *
 * groups:
 * [
 *   {
 *     id: "group-1",
 *     connection: {
 *       type: "club",
 *       title: "...",
 *       description: "..."
 *     },
 *     playerIds: ["...", "...", "...", "..."]
 *   }
 * ]
 *
 * Connections únicamente necesita del jugador:
 *
 * - _id
 * - profileImage
 * - shortName
 * - fullName
 *
 * El hydrator transforma las referencias de players
 * en objetos mínimos para el juego.
 *
 * Primero intenta resolver mediante hydrationContext.playersMap.
 * Si algún jugador no está ahí, hace fallback directo a Player.find().
 */

function normalizePlayer(player, fallbackId = null) {
  if (!player) {
    return null;
  }

  return {
    _id: player?._id?.toString?.() || String(fallbackId || ""),
    profileImage:
      player?.profileImage || player?.image || player?.profileImageUrl || null,
    shortName: player?.shortName || player?.name || player?.fullName || null,
    fullName: player?.fullName || player?.shortName || player?.name || null,
  };
}

export async function hydrateConnections({
  content,
  context,
  scopeId,
  hydrationContext,
}) {
  if (!content) {
    return content;
  }

  const playersMap = hydrationContext?.playersMap;

  /* =========================================================
     PLAYER IDS
  ========================================================= */

  const playerEntries = Array.isArray(content.players) ? content.players : [];

  const playerIds = playerEntries
    .map((entry) => {
      if (!entry?.playerId) {
        return null;
      }

      return String(entry.playerId);
    })
    .filter(Boolean);

  /* =========================================================
     RESOLVE PLAYERS FROM CONTEXT
  ========================================================= */

  const resolvedPlayers = [];
  const missingPlayerIds = [];

  for (const playerId of playerIds) {
    const player = playersMap?.get(playerId);

    if (player) {
      resolvedPlayers.push(normalizePlayer(player, playerId));
      continue;
    }

    missingPlayerIds.push(playerId);
  }

  /* =========================================================
     FALLBACK PLAYER QUERY
  ========================================================= */

  /**
   * Connections puede contener playerId dentro de
   * players[], mientras que buildHydrationContext
   * actualmente no necesariamente detecta ese formato.
   *
   * Si faltan jugadores en playersMap, los resolvemos
   * directamente.
   *
   * IMPORTANTE:
   *
   * Usamos select() para traer únicamente los campos
   * necesarios para Connections.
   */

  if (missingPlayerIds.length > 0) {
    let fallbackPlayers = [];

    try {
      fallbackPlayers = await Player.find({
        _id: {
          $in: missingPlayerIds,
        },
      })
        .select("_id profileImage shortName fullName")
        .lean();
    } catch (error) {
      console.error("[hydrateConnections] Failed to resolve missing players", {
        context,
        scopeId,
        playerIds: missingPlayerIds,
        error,
      });

      return null;
    }

    const fallbackMap = new Map(
      fallbackPlayers.map((player) => [String(player._id), player]),
    );

    for (const playerId of missingPlayerIds) {
      const player = fallbackMap.get(playerId);

      if (!player) {
        console.warn("[hydrateConnections] Player not found", playerId);

        continue;
      }

      resolvedPlayers.push(normalizePlayer(player, playerId));
    }
  }

  /* =========================================================
     PRESERVE ORIGINAL ORDER
  ========================================================= */

  const allPlayersMap = new Map(
    resolvedPlayers.map((player) => [String(player._id), player]),
  );

  const players = playerIds
    .map((playerId) => allPlayersMap.get(playerId))
    .filter(Boolean);

  /* =========================================================
     GROUPS
  ========================================================= */

  const groups = Array.isArray(content.groups)
    ? content.groups.map((group, index) => {
        const connection = group?.connection;

        const connectionTitle =
          typeof connection === "string"
            ? connection
            : connection?.title || "Conexión";

        const explanation =
          typeof connection === "object"
            ? connection?.description || ""
            : group?.explanation || "";

        const playerIds = Array.isArray(group?.playerIds)
          ? group.playerIds
              .map((id) => {
                if (!id) {
                  return null;
                }

                if (typeof id === "object" && id?._id) {
                  return String(id._id);
                }

                return String(id);
              })
              .filter(Boolean)
          : [];

        return {
          ...group,
          id: group?.id || `group-${index + 1}`,
          connection: connectionTitle,
          explanation,
          playerIds,
        };
      })
    : [];

  /* =========================================================
     VALIDATION
  ========================================================= */

  /**
   * Connections necesita exactamente:
   *
   * - 12 jugadores
   * - 3 grupos
   * - 4 jugadores por grupo
   */

  if (players.length !== 12) {
    console.error("[hydrateConnections] Invalid players count", {
      expected: 12,
      received: players.length,
      requested: playerIds.length,
      missing: playerIds.filter((id) => !allPlayersMap.has(id)),
    });

    return null;
  }

  if (groups.length !== 3) {
    console.error("[hydrateConnections] Invalid groups count", {
      expected: 3,
      received: groups.length,
    });

    return null;
  }

  /* =========================================================
     REFERENCE CONSISTENCY
  ========================================================= */

  const hydratedPlayerIds = new Set(
    players
      .map((player) => player?._id)
      .filter(Boolean)
      .map(String),
  );

  for (const group of groups) {
    if (group.playerIds.length !== 4) {
      console.error("[hydrateConnections] Invalid group player count", {
        groupId: group.id,
        expected: 4,
        received: group.playerIds.length,
      });

      return null;
    }

    for (const playerId of group.playerIds) {
      if (!hydratedPlayerIds.has(String(playerId))) {
        console.error("[hydrateConnections] Group references unknown player", {
          groupId: group.id,
          playerId,
        });

        return null;
      }
    }
  }

  /* =========================================================
     RESULT
  ========================================================= */

  return {
    ...content,
    type: "connections",
    players,
    groups,
  };
}
