/**
 * WORDLE NATIONAL HYDRATOR (SCOPED)
 */
export async function hydrateWordleNational({ content, hydrationContext }) {
  const payload = content;

  if (!payload?.nationalTeamId) {
    return content;
  }

  const team = hydrationContext?.nationalTeamsMap?.get(
    String(payload.nationalTeamId),
  );

  if (!team) {
    return payload;
  }

  return {
    type: "nationalTeam",

    words: payload.words || [],

    nationalTeam: {
      _id: team._id,
      name: team.name,
      shortName: team.shortName || team.name,
      country: team.country,
      code: team.code,
      confederation: team.confederation,

      flag: team.flagImage || null,
      logo: team.logoUrl || null,
    },
  };
}
