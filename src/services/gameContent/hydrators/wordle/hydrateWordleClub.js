/**
 * WORDLE CLUB HYDRATOR (SCOPED)
 */
export async function hydrateWordleClub({
  content,
  context,
  scopeId,
  hydrationContext,
}) {
  const payload = content;

  if (!payload?.clubId) {
    return content;
  }

  const club = hydrationContext?.clubsMap?.get(String(payload.clubId));

  if (!club) {
    return payload;
  }

  const stats = resolveScopedClubStats({
    club,
    context,
    scopeId,
  });

  return {
    type: "club",

    club: {
      _id: club._id,
      name: club.name,
      shortName: club.shortName || club.name,
      country: club.country,
      confederation: club.confederation || null,

      logo: club.logoUrl || null,

      fifaRanking: club.fifaRanking || null,
    },

    stats,

    words: payload.words || [],
  };
}

/**
 * CLUB STATS SCOPED
 */
function resolveScopedClubStats({ club, context, scopeId }) {
  if (context === "global") {
    return club.totals || {};
  }

  if (context === "competition") {
    const compStats = club.competitionStats?.find(
      (s) => s.competitionId?.toString?.() === scopeId?.toString(),
    );

    return (
      compStats || {
        titles: 0,
        continentalTitles: 0,
        leagueTitles: 0,
        appearances: 0,
      }
    );
  }

  if (context === "country") {
    const countryStats = club.countryStats?.find(
      (s) => s.country?.toString?.() === scopeId?.toString(),
    );

    return (
      countryStats || {
        leagueTitles: 0,
        cups: 0,
        appearances: 0,
      }
    );
  }

  return club.totals || {};
}
