export async function hydrateTop({ content, hydrationContext }) {
  if (!content) {
    return content;
  }

  const {
    playersMap,
    clubsMap,
    competitionsMap,
    coachesMap,
    nationalTeamsMap,
    shirtsMap,
  } = hydrationContext || {};

  /* =========================================================
     ENTITY HYDRATION
  ========================================================= */

  function hydrateEntity(entity) {
    if (!entity?.entityType || !entity?.entityId) {
      return entity;
    }

    const entityId = String(entity.entityId);

    switch (entity.entityType) {
      case "player": {
        const player = playersMap?.get(entityId);

        if (!player) {
          return entity;
        }

        return {
          ...entity,
          entity: {
            _id: player._id?.toString?.() || entityId,
            shortName: player.shortName || player.fullName || null,
            image: player.profileImage || null,
          },
        };
      }

      case "club": {
        const club = clubsMap?.get(entityId);

        if (!club) {
          return entity;
        }

        return {
          ...entity,
          entity: {
            _id: club._id?.toString?.() || entityId,
            shortName: club.shortName || club.name || null,
            image: club.logoUrl || null,
          },
        };
      }

      case "competition": {
        const competition = competitionsMap?.get(entityId);

        if (!competition) {
          return entity;
        }

        return {
          ...entity,
          entity: {
            _id: competition._id?.toString?.() || entityId,
            shortName: competition.shortName || competition.name || null,
            image: competition.logoUrl || null,
          },
        };
      }

      case "coach": {
        const coach = coachesMap?.get(entityId);

        if (!coach) {
          return entity;
        }

        return {
          ...entity,
          entity: {
            _id: coach._id?.toString?.() || entityId,
            shortName: coach.shortName || coach.fullName || null,
            image: coach.profileImage || null,
          },
        };
      }

      case "nationalTeam": {
        const nationalTeam = nationalTeamsMap?.get(entityId);

        if (!nationalTeam) {
          return entity;
        }

        return {
          ...entity,
          entity: {
            _id: nationalTeam._id?.toString?.() || entityId,
            shortName: nationalTeam.shortName || nationalTeam.name || null,
            image: nationalTeam.flagImage || nationalTeam.logoUrl || null,
          },
        };
      }

      case "shirt": {
        return hydrateShirtEntity({
          entity,
          entityId,
          shirtsMap,
          clubsMap,
          nationalTeamsMap,
        });
      }

      default:
        return entity;
    }
  }

  /* =========================================================
     SHIRT
  ========================================================= */

  function hydrateShirtEntity({
    entity,
    entityId,
    shirtsMap,
    clubsMap,
    nationalTeamsMap,
  }) {
    const shirt = shirtsMap?.get(entityId);

    if (!shirt) {
      return entity;
    }

    let owner = null;

    if (shirt.ownerType === "club") {
      const club = clubsMap?.get(String(shirt.ownerId));

      if (club) {
        owner = {
          _id: club._id?.toString?.() || String(shirt.ownerId),
          shortName: club.shortName || club.name || null,
          image: club.logoUrl || null,
        };
      }
    }

    if (shirt.ownerType === "nationalTeam") {
      const nationalTeam = nationalTeamsMap?.get(String(shirt.ownerId));

      if (nationalTeam) {
        owner = {
          _id: nationalTeam._id?.toString?.() || String(shirt.ownerId),

          shortName: nationalTeam.shortName || nationalTeam.name || null,

          image: nationalTeam.flagImage || nationalTeam.logoUrl || null,
        };
      }
    }

    return {
      ...entity,

      entity: {
        _id: shirt._id?.toString?.() || entityId,

        image: shirt.images?.full || [],

        ownerType: shirt.ownerType,

        owner,
      },
    };
  }

  /* =========================================================
     HYDRATE ENTITY REFERENCE
  ========================================================= */

  function hydrateReference(reference) {
    if (!reference) {
      return reference;
    }

    /*
     * Entity references necesitan resolverse
     * contra los maps.
     *
     * Value references ya contienen su valor
     * persistido y deben permanecer intactos.
     */

    if (reference.type === "entity") {
      return hydrateEntity(reference);
    }

    return reference;
  }

  /* =========================================================
     TOP CONTENT
  ========================================================= */

  return {
    ...content,

    entries: (content.entries || []).map((entry) => ({
      ...entry,

      /*
       * ANSWER
       *
       * entity -> hydrate
       * value  -> mantener intacto
       */

      answer: hydrateReference(entry.answer),

      /*
       * PRIMARY VALUE
       *
       * Es un value persistido.
       * NO debe intentar resolverse nuevamente.
       */

      primaryValue: entry.primaryValue
        ? {
            ...entry.primaryValue,
          }
        : entry.primaryValue,

      /*
       * HINTS
       *
       * Pueden ser entity o value.
       */

      hints: (entry.hints || []).map(hydrateReference),

      /*
       * REVEALS
       *
       * Pueden ser entity o value.
       */

      reveals: (entry.reveals || []).map(hydrateReference),
    })),
  };
}
