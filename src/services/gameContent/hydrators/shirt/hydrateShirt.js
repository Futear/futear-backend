export async function hydrateShirt({ content, hydrationContext }) {
  const shirt = hydrationContext?.shirtsMap?.get(String(content.shirtId));

  if (!shirt) {
    return null;
  }

  let owner = null;

  if (shirt.ownerType === "club") {
    owner = hydrationContext?.clubsMap?.get(String(shirt.ownerId));
  }

  if (shirt.ownerType === "nationalTeam") {
    owner = hydrationContext?.nationalTeamsMap?.get(String(shirt.ownerId));
  }

  return {
    shirt: {
      _id: shirt._id.toString(),

      ownerType: shirt.ownerType,

      owner: owner
        ? {
            _id: owner._id.toString(),
            name: owner.name,
            shortName: owner.shortName,
            logo: owner.logo || owner.logoUrl || owner.flagImage || null,
          }
        : null,

      badgeVariant: shirt.badgeVariant,

      brand: shirt.brand,

      sponsors: shirt.sponsors || [],

      type: shirt.type,

      yearsUsed: shirt.yearsUsed || [],

      images: {
        ...shirt.images,
        full: shirt.images?.full || [],
      },
    },
  };
}
