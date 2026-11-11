import mongoose from "mongoose";

import Player from "../../../models/Player.js";

import { hasActionImage, toNumberOrZero } from "./helpers.js";

import { elapsedMs, now } from "../diagnostics/timing.js";

const STAT_FIELDS = {
  goals: "goals",
  matches: "appearances",
  appearances: "appearances",
  assists: "assists",
  yellowcards: "yellowCards",
  redcards: "redCards",
  minutesplayed: "minutesPlayed",
};

function hasStat(stats, field) {
  return (
    stats &&
    stats[field] !== undefined &&
    stats[field] !== null &&
    Number.isFinite(Number(stats[field]))
  );
}

function getActionImageFromClub(clubStats, clubId) {
  if (!clubId) return null;

  const selectedClub = clubStats.find(
    (club) =>
      String(club.clubId) === String(clubId) &&
      hasActionImage(club.actionImage),
  );

  return selectedClub?.actionImage?.trim() || null;
}

function getGlobalActionImage(clubStats) {
  const selectedClub = clubStats.find((club) =>
    hasActionImage(club.actionImage),
  );

  return selectedClub?.actionImage?.trim() || null;
}

function getCompetitionActionImage(competitionStats, competitionId) {
  const selectedCompetition = competitionStats.find(
    (competition) =>
      String(competition.competitionId) === String(competitionId),
  );

  if (!hasActionImage(selectedCompetition?.actionImage)) {
    return null;
  }

  return selectedCompetition.actionImage.trim();
}

export async function generateMoreOrLessContent({
  context,
  scopeId,
  entityId,
  statKey,
  gameType,
}) {
  const normalizedStatKey = String(statKey || "").toLowerCase();
  const statField = STAT_FIELDS[normalizedStatKey];
  const generatedAt = Date.now();

  /* Instrumentacion ligera (una linea por corrida): consulta
     Mongo vs procesamiento posterior. No altera resultados. */
  const totalStartedAt = now();

  const createEmptyContent = () => ({
    type: "generated",
    gameType,
    context,
    scopeId: scopeId || null,
    generatedAt,
    seed: `${context}-${entityId || "global"}-${statKey}-empty-${generatedAt}`,
    payload: {
      players: [],
      statKey,
    },
  });

  // console.log("[MoreOrLess] Inicio:", {
  //   gameType,
  //   context,
  //   scopeId: scopeId || null,
  //   entityId: entityId || null,
  //   statKey,
  //   statField: statField || null,
  // });

  if (!statField) {
    console.error("[MoreOrLess] Estadística no soportada:", statKey);
    return createEmptyContent();
  }

  if (!["global", "club", "competition"].includes(context)) {
    console.error("[MoreOrLess] Contexto no soportado:", context);
    return createEmptyContent();
  }

  let entityObjectId = null;

  if (context !== "global") {
    if (!entityId || !mongoose.Types.ObjectId.isValid(String(entityId))) {
      console.error("[MoreOrLess] entityId inválido:", {
        gameType,
        context,
        scopeId,
        entityId,
      });

      return createEmptyContent();
    }

    entityObjectId = new mongoose.Types.ObjectId(String(entityId));
  }

  const actionImageCondition = {
    actionImage: {
      $type: "string",
      $regex: /\S/,
    },
  };

  let matchQuery;

  if (context === "global") {
    // Global: estadísticas totales e imagen válida en algún club.
    matchQuery = {
      [`totals.${statField}`]: {
        $exists: true,
        $ne: null,
      },
      clubStats: {
        $elemMatch: actionImageCondition,
      },
    };
  } else if (context === "club") {
    // Club: estadística e imagen del club objetivo,
    // ambas dentro del mismo registro de clubStats.
    matchQuery = {
      clubStats: {
        $elemMatch: {
          clubId: entityObjectId,
          ...actionImageCondition,
          [statField]: {
            $exists: true,
            $ne: null,
          },
        },
      },
    };
  } else {
    // Competition: la estadística y la actionImage
    // deben existir en la misma entrada de competitionStats.
    matchQuery = {
      competitionStats: {
        $elemMatch: {
          competitionId: entityObjectId,
          ...actionImageCondition,
          [statField]: {
            $exists: true,
            $ne: null,
          },
        },
      },
    };
  }

  let players;

  const queryStartedAt = now();

  try {
    players = await Player.aggregate([
      {
        $match: matchQuery,
      },
      {
        $project: {
          _id: 1,
          fullName: 1,
          shortName: 1,
          popularity: 1,
          positions: 1,
          currentClub: 1,
          totals: 1,
          clubStats: 1,
          competitionStats: 1,
        },
      },
      {
        $sample: {
          size: 100,
        },
      },
    ]);
  } catch (error) {
    console.error("[MoreOrLess] Error en aggregate:", {
      gameType,
      context,
      scopeId,
      entityId,
      statKey,
      statField,
      message: error?.message,
      stack: error?.stack,
    });

    throw error;
  }

  const queryMs = elapsedMs(queryStartedAt);

  const processStartedAt = now();

  const normalizedPlayers = [];

  let skippedMissingSource = 0;
  let skippedMissingImage = 0;
  let skippedInvalidStat = 0;

  for (const player of players) {
    const clubStats = player.clubStats || [];
    const competitionStats = player.competitionStats || [];

    let sourceStats = null;
    let actionImage = null;

    if (context === "global") {
      sourceStats = player.totals || {};
      actionImage = getGlobalActionImage(clubStats);
    } else if (context === "club") {
      // Se busca el registro exacto del club.
      const selectedClub = clubStats.find(
        (club) =>
          String(club.clubId) === String(entityObjectId) &&
          hasActionImage(club.actionImage) &&
          hasStat(club, statField),
      );

      if (!selectedClub) {
        skippedMissingSource++;
        continue;
      }

      sourceStats = selectedClub;
      actionImage = selectedClub.actionImage.trim();
    } else {
      // Se busca el registro exacto de la competición.
      // La imagen se obtiene exclusivamente de ese registro.
      const selectedCompetition = competitionStats.find(
        (competition) =>
          String(competition.competitionId) === String(entityObjectId) &&
          hasActionImage(competition.actionImage) &&
          hasStat(competition, statField),
      );

      if (!selectedCompetition) {
        skippedMissingSource++;
        continue;
      }

      sourceStats = selectedCompetition;
      actionImage = getCompetitionActionImage(competitionStats, entityObjectId);
    }

    if (!hasActionImage(actionImage)) {
      skippedMissingImage++;
      continue;
    }

    if (!hasStat(sourceStats, statField)) {
      skippedMissingSource++;
      continue;
    }

    const selectedValue = Number(sourceStats[statField]);

    if (!Number.isFinite(selectedValue)) {
      skippedInvalidStat++;
      continue;
    }

    const stats = {
      goals: toNumberOrZero(sourceStats.goals),
      appearances: toNumberOrZero(sourceStats.appearances),
      assists: toNumberOrZero(sourceStats.assists),
      yellowCards: toNumberOrZero(sourceStats.yellowCards),
      redCards: toNumberOrZero(sourceStats.redCards),
      minutesPlayed: toNumberOrZero(sourceStats.minutesPlayed),
    };

    if (normalizedStatKey === "matches") {
      stats.matches = selectedValue;
    }

    normalizedPlayers.push({
      _id: player._id,
      fullName: player.fullName,
      shortName: player.shortName,
      actionImage: actionImage.trim(),
      popularity: player.popularity || 0,
      positions: player.positions || [],
      stats,
      currentClub: player.currentClub,
    });
  }

  // console.log("[MoreOrLess] Resultado:", {
  //   gameType,
  //   context,
  //   entityId: entityObjectId ? String(entityObjectId) : null,
  //   encontradosEnMongo: players.length,
  //   normalizados: normalizedPlayers.length,
  //   omitidosSinOrigen: skippedMissingSource,
  //   omitidosSinActionImage: skippedMissingImage,
  //   omitidosConEstadisticaInvalida: skippedInvalidStat,
  //   muestra: normalizedPlayers.slice(0, 3).map((player) => ({
  //     id: String(player._id),
  //     nombre: player.fullName,
  //     actionImage: player.actionImage,
  //     stats: player.stats,
  //   })),
  // });

  console.log("[MoreOrLess] Generacion completada", {
    gameType,
    context,
    queryMs,
    processMs: elapsedMs(processStartedAt),
    totalDurationMs: elapsedMs(totalStartedAt),
    candidatesFromMongo: players.length,
    normalizedPlayers: normalizedPlayers.length,
    skippedMissingSource,
    skippedMissingImage,
    skippedInvalidStat,
  });

  return {
    type: "generated",
    gameType,
    context,
    scopeId: scopeId || null,
    generatedAt,
    seed: `${context}-${entityId || "global"}-${statKey}-${generatedAt}`,
    payload: {
      players: normalizedPlayers,
      statKey,
    },
  };
}
