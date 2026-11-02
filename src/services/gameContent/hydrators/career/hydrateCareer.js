export async function hydrateCareer({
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

  /*
   * =========================================================
   * CAREER HISTORY
   * =========================================================
   *
   * Prioridad:
   *
   * 1. GameContent.careerHistory
   * 2. Player.careerHistory
   *
   * La salida final siempre será:
   *
   * career: [...]
   *
   * Sin leagueId ni competitionName.
   */

  const careerHistory = hydrateCareerHistory({
    careerHistory: payload.careerHistory,
    player,
    hydrationContext,
  });

  /*
   * =========================================================
   * CURRENT CLUB
   * =========================================================
   */

  const currentClub = resolveCurrentClub({
    player,
    careerHistory,
    hydrationContext,
  });

  /*
   * =========================================================
   * STATS
   * =========================================================
   */

  const stats = resolveScopedStats({
    player,
    context,
    hydrationContext,
  });

  /*
   * =========================================================
   * PLAYER
   * =========================================================
   *
   * IMPORTANTE:
   *
   * - shortName en lugar de fullName
   * - nationalities
   * - retirementDate
   * - deathDate
   * - NO country singular
   */

  return {
    type: "career",

    player: {
      _id: player._id || null,

      shortName: resolvePlayerShortName(player),

      birthdate: player.birthdate || null,

      retirementDate: resolveRetirementDate(player),

      deathDate: resolveDeathDate(player),

      profileImage:
        player.profileImage || player.image || player.profileImageUrl || null,

      positions: hydratePositions(player),

      nationalities: hydrateNationalities({
        player,
        hydrationContext,
      }),

      currentClub,

      stats,
    },

    /*
     * La carrera hidratada queda únicamente acá.
     */
    career: careerHistory,
  };
}

/*
 * =========================================================
 * PLAYER SHORT NAME
 * =========================================================
 */

function resolvePlayerShortName(player) {
  if (!player) {
    return null;
  }

  return (
    player.shortName ||
    player.name ||
    player.displayName ||
    player.fullName ||
    null
  );
}

/*
 * =========================================================
 * RETIREMENT DATE
 * =========================================================
 *
 * Soporta distintos nombres por compatibilidad con datos
 * existentes del scraper / Mongo.
 */

function resolveRetirementDate(player) {
  if (!player) {
    return null;
  }

  return (
    player.retirementDate ||
    player.retiredDate ||
    player.retirementAt ||
    player.retiredAt ||
    player.dateOfRetirement ||
    null
  );
}

/*
 * =========================================================
 * DEATH DATE
 * =========================================================
 *
 * Soporta distintos nombres por compatibilidad.
 */

function resolveDeathDate(player) {
  if (!player) {
    return null;
  }

  return (
    player.deathDate ||
    player.dateOfDeath ||
    player.diedAt ||
    player.deceasedDate ||
    null
  );
}

/*
 * =========================================================
 * CAREER HISTORY
 * =========================================================
 */

function hydrateCareerHistory({ careerHistory, player, hydrationContext }) {
  const source = Array.isArray(careerHistory)
    ? careerHistory
    : Array.isArray(player?.careerHistory)
      ? player.careerHistory
      : [];

  return source
    .map((entry, index) => {
      const clubId = entry?.clubId
        ? String(entry.clubId)
        : entry?.club?._id
          ? String(entry.club._id)
          : entry?.club?.id
            ? String(entry.club.id)
            : null;

      /*
       * =======================================================
       * CLUB
       * =======================================================
       */

      const club = clubId ? hydrationContext?.clubsMap?.get(clubId) : null;

      const clubName =
        club?.shortName ||
        club?.name ||
        entry?.clubName ||
        entry?.club?.shortName ||
        entry?.club?.name ||
        "Club desconocido";

      const logoUrl =
        club?.logoUrl ||
        club?.logo ||
        club?.shieldImage ||
        club?.image ||
        entry?.logoUrl ||
        entry?.club?.logoUrl ||
        entry?.club?.logo ||
        entry?.club?.shieldImage ||
        entry?.club?.image ||
        null;

      const country =
        normalizeCountryName(club?.country) ||
        normalizeCountryName(entry?.country) ||
        normalizeCountryName(entry?.club?.country) ||
        null;

      /*
       * =======================================================
       * DATES
       * =======================================================
       */

      const fromDate = entry?.fromDate || entry?.from || null;

      const toDate = entry?.toDate || entry?.to || null;

      /*
       * =======================================================
       * CAREER ENTRY
       * =======================================================
       *
       * Career NO necesita:
       *
       * - leagueId
       * - competitionName
       * - competition
       *
       * Solamente:
       *
       * club + fechas + país + logo.
       */

      return {
        index,

        clubId,

        clubName,

        logoUrl,

        country,

        fromDate,

        toDate,
      };
    })
    .filter((entry) => {
      /*
       * Evitamos entradas completamente inválidas.
       *
       * Esto también ayuda a que una entrada de liga/
       * competición que no tenga club no termine apareciendo
       * en el timeline.
       */
      return Boolean(entry.clubId || entry.clubName);
    });
}

/*
 * =========================================================
 * CURRENT CLUB
 * =========================================================
 */

function resolveCurrentClub({ player, careerHistory, hydrationContext }) {
  /*
   * =======================================================
   * 1. PLAYER.CURRENTCLUB
   * =======================================================
   */

  const currentClubRef = player?.currentClub?.clubId;

  if (currentClubRef) {
    const populatedClub =
      typeof currentClubRef === "object"
        ? currentClubRef
        : hydrationContext?.clubsMap?.get(String(currentClubRef));

    if (populatedClub) {
      return normalizeClub(populatedClub);
    }
  }

  /*
   * =======================================================
   * 2. CAREER HISTORY
   * =======================================================
   *
   * toDate === null = club actual.
   */

  if (Array.isArray(careerHistory)) {
    const activeCareer = careerHistory.find(
      (entry) => entry?.toDate == null && entry?.clubId,
    );

    if (activeCareer?.clubId) {
      const club = hydrationContext?.clubsMap?.get(String(activeCareer.clubId));

      if (club) {
        return normalizeClub(club);
      }

      /*
       * Fallback si el club no está en clubsMap.
       */

      return {
        _id: activeCareer.clubId,
        name: activeCareer.clubName || null,
        shortName: activeCareer.clubName || null,
        logoUrl: activeCareer.logoUrl || null,
        country: normalizeCountry(activeCareer.country),
      };
    }
  }

  return null;
}

/*
 * =========================================================
 * NORMALIZE CLUB
 * =========================================================
 */

function normalizeClub(club) {
  if (!club) {
    return null;
  }

  return {
    _id: club._id || null,

    name: club.name || club.shortName || null,

    shortName: club.shortName || club.name || null,

    logoUrl:
      club.logoUrl || club.logo || club.shieldImage || club.image || null,

    country: normalizeCountry(club.country),
  };
}

/*
 * =========================================================
 * NATIONALITIES
 * =========================================================
 */

function hydrateNationalities({ player, hydrationContext }) {
  if (!Array.isArray(player?.nationalities)) {
    return [];
  }

  return player.nationalities.map((nationality) => {
    if (typeof nationality === "object") {
      return {
        _id: nationality._id || null,

        name:
          nationality.name ||
          nationality.country ||
          nationality.shortName ||
          null,

        code: nationality.code || nationality.isoCode || null,

        flagImage:
          nationality.flagImage ||
          nationality.flag ||
          nationality.flagUrl ||
          null,
      };
    }

    return {
      _id: null,
      name: nationality,
      code: null,
      flagImage: null,
    };
  });
}

/*
 * =========================================================
 * POSITIONS
 * =========================================================
 */

function hydratePositions(player) {
  if (!Array.isArray(player?.positions)) {
    return [];
  }

  return player.positions.map((position) => {
    if (typeof position === "string") {
      return position;
    }

    return {
      _id: position?._id || null,

      name: position?.name || position?.shortName || position?.position || null,
    };
  });
}

/*
 * =========================================================
 * NORMALIZE COUNTRY
 * =========================================================
 */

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
    _id: country._id || null,

    name: country.name || country.country || country.shortName || null,

    code: country.code || country.isoCode || country.iso2 || null,

    flagImage: country.flagImage || country.flag || country.flagUrl || null,
  };
}

function normalizeCountryName(country) {
  if (!country) {
    return null;
  }

  if (typeof country === "string") {
    return country;
  }

  return country.name || country.country || country.shortName || null;
}

/*
 * =========================================================
 * SCOPED STATS
 * =========================================================
 */

function resolveScopedStats({ player, context, hydrationContext }) {
  /*
   * GLOBAL
   */

  if (context === "global") {
    return normalizeStats(player?.totals);
  }

  const scopeEntityId = hydrationContext?.scopeEntityId;

  if (!scopeEntityId) {
    return {
      goals: 0,
      appearances: 0,
      assists: 0,
    };
  }

  const entityId = String(scopeEntityId);

  /*
   * CLUB
   */

  if (context === "club") {
    const clubStats = player?.clubStats?.find(
      (stat) => String(stat?.clubId || "") === entityId,
    );

    return normalizeStats(clubStats);
  }

  /*
   * COMPETITION
   */

  if (context === "competition") {
    const competitionStats = player?.competitionStats?.find(
      (stat) => String(stat?.competitionId || "") === entityId,
    );

    return normalizeStats(competitionStats);
  }

  /*
   * NATIONAL TEAM
   */

  if (context === "country") {
    const nationalStats = player?.nationalStats?.find(
      (stat) => String(stat?.nationalTeamId || "") === entityId,
    );

    return normalizeStats(nationalStats);
  }

  return normalizeStats(player?.totals);
}

/*
 * =========================================================
 * NORMALIZE STATS
 * =========================================================
 */

function normalizeStats(stats) {
  return {
    goals: Number(stats?.goals ?? 0),

    appearances: Number(stats?.appearances ?? stats?.matches ?? 0),

    assists: Number(stats?.assists ?? 0),
  };
}
