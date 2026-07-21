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

  const club = player.currentClub?.clubId;

  const stats = resolveScopedStats({
    player,
    context,
    scopeId,
  });

  return {
    type: "player",

    player: {
      _id: player._id,

      fullName: player.fullName,

      profileImage: player.profileImage || null,

      positions: player.positions || [],

      nationalities: player.nationalities || [],

      currentClub: club
        ? {
            _id: club._id,
            name: club.name,
            shortName: club.shortName,
            logo: club.logoUrl,
          }
        : null,

      stats,
    },

    words: payload.words || [],
  };
}

function resolveScopedStats({ player, context, scopeId }) {
  if (context === "global") {
    return player.totals || {};
  }

  if (context === "club") {
    const clubStats = player.clubStats?.find(
      (s) => s.clubId?.toString?.() === scopeId?.toString(),
    );

    return (
      clubStats || {
        goals: 0,
        appearances: 0,
        assists: 0,
      }
    );
  }

  if (context === "competition") {
    const compStats = player.competitionStats?.find(
      (s) => s.competitionId?.toString?.() === scopeId?.toString(),
    );

    return (
      compStats || {
        goals: 0,
        appearances: 0,
        assists: 0,
      }
    );
  }

  if (context === "country") {
    const natStats = player.nationalStats?.find(
      (s) => s.nationalTeamId?.toString?.() === scopeId?.toString(),
    );

    return (
      natStats || {
        goals: 0,
        appearances: 0,
        assists: 0,
      }
    );
  }

  return player.totals || {};
}
