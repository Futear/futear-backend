export async function hydrateWordlePlayer({
  content,
  context,
  scopeId,
  hydrationContext,
}) {
  const payload = content;

  if (!payload?.playerId) {
    return content;
  }

  const player = hydrationContext?.playersMap?.get(String(payload.playerId));

  if (!player) {
    return payload;
  }

  /* =======================================================
     CURRENT CLUB
  ======================================================= */

  const currentClub = resolveCurrentClub({
    player,
    hydrationContext,
  });

  /* =======================================================
     STATS SEGÚN CONTEXTO
  ======================================================= */

  const stats = resolveScopedStats({
    player,
    context,
    hydrationContext,
  });

  /* =======================================================
     RESULT
  ======================================================= */

  return {
    type: "player",

    player: {
      _id: player._id,
      fullName: player.fullName,
      profileImage: player.profileImage || null,
      positions: player.positions || [],
      nationalities: player.nationalities || [],
      currentClub,
      stats,
    },

    words: payload.words || [],
  };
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

  if (typeof currentClubRef === "object" && currentClubRef._id) {
    return {
      _id: currentClubRef._id,
      name: currentClubRef.name || null,
      shortName: currentClubRef.shortName || null,
      logo: currentClubRef.logoUrl || null,
      logoUrl: currentClubRef.logoUrl || null,
      country: currentClubRef.country || null,
    };
  }

  /* =======================================================
     FALLBACK MAP
  ======================================================= */

  const club = hydrationContext?.clubsMap?.get(String(currentClubRef));

  if (!club) {
    return null;
  }

  return {
    _id: club._id,
    name: club.name || null,
    shortName: club.shortName || null,
    logo: club.logoUrl || null,
    logoUrl: club.logoUrl || null,
    country: club.country || null,
  };
}

/* =========================================================
   SCOPED STATS
========================================================= */

function resolveScopedStats({ player, context, hydrationContext }) {
  /* =======================================================
     GLOBAL
  ======================================================= */

  if (context === "global") {
    return player.totals || {};
  }

  /*
   * IMPORTANTE:
   *
   * scopeEntityId es el ID REAL de la entidad.
   *
   * Nunca usamos scopeId como fallback.
   */
  const scopeEntityId = hydrationContext?.scopeEntityId;

  if (!scopeEntityId) {
    return {
      goals: 0,
      appearances: 0,
      assists: 0,
    };
  }

  const entityId = String(scopeEntityId);

  /* =======================================================
     CLUB
  ======================================================= */

  if (context === "club") {
    const clubStats = player.clubStats?.find(
      (stat) => String(stat?.clubId || "") === entityId,
    );

    return (
      clubStats || {
        goals: 0,
        appearances: 0,
        assists: 0,
      }
    );
  }

  /* =======================================================
     COMPETITION
  ======================================================= */

  if (context === "competition") {
    const competitionStats = player.competitionStats?.find(
      (stat) => String(stat?.competitionId || "") === entityId,
    );

    return (
      competitionStats || {
        goals: 0,
        appearances: 0,
        assists: 0,
      }
    );
  }

  /* =======================================================
     COUNTRY
  ======================================================= */

  if (context === "country") {
    const nationalStats = player.nationalStats?.find(
      (stat) => String(stat?.nationalTeamId || "") === entityId,
    );

    return (
      nationalStats || {
        goals: 0,
        appearances: 0,
        assists: 0,
      }
    );
  }

  /* =======================================================
     FALLBACK
  ======================================================= */

  return player.totals || {};
}
