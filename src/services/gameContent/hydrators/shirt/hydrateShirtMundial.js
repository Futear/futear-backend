import { hydrateShirt } from "./hydrateShirt.js";

export async function hydrateShirtMundial({ content, hydrationContext }) {
  const dto = await hydrateShirt({
    content,
    hydrationContext,
  });

  if (!dto?.shirt) {
    return null;
  }

  const shirt = hydrationContext?.shirtsMap?.get(String(content.shirtId));

  if (!shirt) {
    return dto;
  }

  const competitionId = shirt.competitionsUsed?.[0]?.competitionId;

  if (!competitionId) {
    return dto;
  }

  const competition = hydrationContext?.competitionsMap?.get(
    String(competitionId),
  );

  dto.shirt.competition = competition
    ? {
        _id: competition._id.toString(),
        name: competition.name,
        shortName: competition.shortName,
        logo: competition.logo,
      }
    : null;

  return dto;
}
