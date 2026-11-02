/* =========================================================
   ENTITY HYDRATION
========================================================= */

function normalizeEntityType(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[-_]/g, "");
}

function getMapEntity(map, id) {
  if (!map || !id) {
    return null;
  }

  return map.get?.(String(id)) || null;
}

function getEntityId(entity) {
  if (!entity) {
    return null;
  }

  return entity?.entityId || entity?.entity?._id || entity?.entity?.id || null;
}

/* =========================================================
   HYDRATE ENTITY
========================================================= */

function hydrateEntity(
  entity,
  { playersMap, clubsMap, competitionsMap, coachesMap, nationalTeamsMap } = {},
) {
  if (!entity) {
    return entity;
  }

  if (entity?.type !== "entity" || !entity?.entityType || !entity?.entityId) {
    return entity;
  }

  const entityId = String(entity.entityId);
  const entityType = normalizeEntityType(entity.entityType);

  /* =======================================================
     PLAYER
  ======================================================= */

  if (entityType === "player") {
    const player = getMapEntity(playersMap, entityId);

    if (!player) {
      return entity;
    }

    const existingEntity = entity.entity || {};

    return {
      ...entity,

      entity: {
        ...existingEntity,

        _id: player._id?.toString?.() || existingEntity._id || entityId,

        shortName:
          player.shortName ||
          player.fullName ||
          existingEntity.shortName ||
          null,

        name: player.fullName || existingEntity.name || null,

        fullName: player.fullName || existingEntity.fullName || null,

        image: player.profileImage || existingEntity.image || null,
      },
    };
  }

  /* =======================================================
     CLUB
  ======================================================= */

  if (entityType === "club") {
    const club = getMapEntity(clubsMap, entityId);

    if (!club) {
      return entity;
    }

    const existingEntity = entity.entity || {};

    const logo =
      club.logoUrl ||
      club.logo ||
      existingEntity.logoUrl ||
      existingEntity.image ||
      null;

    return {
      ...entity,

      entity: {
        ...existingEntity,

        _id: club._id?.toString?.() || existingEntity._id || entityId,

        shortName:
          club.shortName || club.name || existingEntity.shortName || null,

        name: club.name || club.shortName || existingEntity.name || null,

        logoUrl: logo,
        image: logo,
      },
    };
  }

  /* =======================================================
     NATIONAL TEAM
  ======================================================= */

  if (
    entityType === "nationalteam" ||
    entityType === "selection" ||
    entityType === "seleccion"
  ) {
    const nationalTeam = getMapEntity(nationalTeamsMap, entityId);

    if (!nationalTeam) {
      return entity;
    }

    const existingEntity = entity.entity || {};

    const logo =
      nationalTeam.flagImage ||
      nationalTeam.logoUrl ||
      nationalTeam.logo ||
      existingEntity.logoUrl ||
      existingEntity.image ||
      null;

    return {
      ...entity,

      entity: {
        ...existingEntity,

        _id: nationalTeam._id?.toString?.() || existingEntity._id || entityId,

        shortName:
          nationalTeam.shortName ||
          nationalTeam.name ||
          existingEntity.shortName ||
          null,

        name:
          nationalTeam.name ||
          nationalTeam.shortName ||
          existingEntity.name ||
          null,

        logoUrl: logo,
        image: logo,
      },
    };
  }

  /* =======================================================
     COMPETITION
  ======================================================= */

  if (entityType === "competition") {
    const competition = getMapEntity(competitionsMap, entityId);

    if (!competition) {
      return entity;
    }

    const existingEntity = entity.entity || {};

    const logo =
      competition.logoUrl ||
      competition.logo ||
      existingEntity.logoUrl ||
      existingEntity.image ||
      null;

    const competitionType =
      competition.type || existingEntity.competitionType || null;

    return {
      ...entity,

      /**
       * NO tocamos:
       *
       * type: "entity"
       *
       * porque es el tipo de referencia.
       */

      competitionType,

      entity: {
        ...existingEntity,

        _id: competition._id?.toString?.() || existingEntity._id || entityId,

        shortName:
          competition.shortName ||
          competition.name ||
          existingEntity.shortName ||
          null,

        name:
          competition.name ||
          competition.shortName ||
          existingEntity.name ||
          null,

        /**
         * Tipo real de competición.
         *
         * league
         * cup
         * international
         * award
         */
        competitionType,

        logoUrl: logo,
        image: logo,

        /**
         * Información útil por si MatchCard
         * quiere mostrarla posteriormente.
         */
        slug: competition.slug || existingEntity.slug || null,

        scope: competition.scope || existingEntity.scope || null,

        regionType: competition.regionType || existingEntity.regionType || null,
      },
    };
  }

  /* =======================================================
     COACH
  ======================================================= */

  if (entityType === "coach") {
    const coach = getMapEntity(coachesMap, entityId);

    if (!coach) {
      return entity;
    }

    const existingEntity = entity.entity || {};

    return {
      ...entity,

      entity: {
        ...existingEntity,

        _id: coach._id?.toString?.() || existingEntity._id || entityId,

        shortName:
          coach.shortName || coach.fullName || existingEntity.shortName || null,

        name: coach.fullName || existingEntity.name || null,

        fullName: coach.fullName || existingEntity.fullName || null,

        image: coach.profileImage || existingEntity.image || null,
      },
    };
  }

  return entity;
}

/* =========================================================
   REFERENCE
========================================================= */

function hydrateReference(reference, maps) {
  if (!reference) {
    return reference;
  }

  if (
    reference?.type === "entity" &&
    reference?.entityType &&
    reference?.entityId
  ) {
    return hydrateEntity(reference, maps);
  }

  return reference;
}

/* =========================================================
   PLAYER
========================================================= */

function hydratePlayer(player, maps) {
  return hydrateReference(player, maps);
}

/* =========================================================
   GOAL
========================================================= */

function hydrateGoal(goal, maps) {
  if (!goal) {
    return goal;
  }

  return {
    ...goal,

    player: hydrateReference(goal.player, maps),
  };
}

/* =========================================================
   MANAGER
========================================================= */

function hydrateManager(manager, maps) {
  if (!manager) {
    return manager;
  }

  return {
    ...manager,

    coach: manager.coach
      ? hydrateReference(manager.coach, maps)
      : manager.coach,
  };
}

/* =========================================================
   MATCH
========================================================= */

function hydrateMatchObject(match, maps) {
  if (!match) {
    return match;
  }

  return {
    ...match,

    homeTeam: hydrateReference(match.homeTeam, maps),

    awayTeam: hydrateReference(match.awayTeam, maps),

    competition: hydrateReference(match.competition, maps),

    players: {
      ...match.players,

      home: Array.isArray(match.players?.home)
        ? match.players.home.map((player) => hydratePlayer(player, maps))
        : [],

      away: Array.isArray(match.players?.away)
        ? match.players.away.map((player) => hydratePlayer(player, maps))
        : [],
    },

    goals: Array.isArray(match.goals)
      ? match.goals.map((goal) => hydrateGoal(goal, maps))
      : [],

    managers: Array.isArray(match.managers)
      ? match.managers.map((manager) => hydrateManager(manager, maps))
      : [],
  };
}

/* =========================================================
   ANSWER
========================================================= */

function hydrateAnswer(answer, maps) {
  if (!answer) {
    return answer;
  }

  return {
    ...answer,

    homeTeam: hydrateReference(answer.homeTeam, maps),

    awayTeam: hydrateReference(answer.awayTeam, maps),

    competition: hydrateReference(answer.competition, maps),

    scorers: Array.isArray(answer.scorers)
      ? answer.scorers.map((scorer) => hydrateReference(scorer, maps))
      : answer.scorers,

    scopeScorers: Array.isArray(answer.scopeScorers)
      ? answer.scopeScorers.map((scorer) => hydrateReference(scorer, maps))
      : answer.scopeScorers,
  };
}

/* =========================================================
   PAYLOAD
========================================================= */

function hydratePayload(payload, maps) {
  if (!payload) {
    return payload;
  }

  return {
    ...payload,

    type: payload.type || "match",

    match: hydrateMatchObject(payload.match, maps),

    answer: hydrateAnswer(payload.answer, maps),

    extraClues: Array.isArray(payload.extraClues) ? payload.extraClues : [],
  };
}

/* =========================================================
   MAIN
========================================================= */

export async function hydrateMatch({
  content,
  context,
  scopeId,
  hydrationContext,
}) {
  if (!content) {
    return content;
  }

  const maps = hydrationContext || {};

  /**
   * CASO 1
   *
   * El caller entrega:
   *
   * {
   *   payload: {
   *     type: "match",
   *     match: {...},
   *     answer: {...}
   *   }
   * }
   *
   * Mantenemos exactamente esa estructura.
   */
  if (content?.payload) {
    const hydratedPayload = hydratePayload(content.payload, maps);

    return {
      ...content,
      payload: hydratedPayload,
    };
  }

  /**
   * CASO 2
   *
   * El caller entrega directamente:
   *
   * {
   *   type: "match",
   *   match: {...},
   *   answer: {...}
   * }
   *
   * Devolvemos exactamente esa estructura.
   */
  if (content?.match || content?.answer || content?.type === "match") {
    return hydratePayload(content, maps);
  }

  return content;
}

export default hydrateMatch;
