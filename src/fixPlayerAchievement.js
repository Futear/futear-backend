import dotenv from "dotenv";
dotenv.config({ override: true });

import mongoose from "mongoose";
import Player from "./models/Player.js";

/* =========================================================
   CONFIG
========================================================= */

// Cambiar a true para aplicar los cambios en MongoDB.
const APPLY_CHANGES = true;

// Cantidad de jugadores procesados por lote.
const BATCH_SIZE = 500;

/* =========================================================
   MAIN
========================================================= */

async function main() {
  const MONGODB_URI = process.env.MONGODB_URI;

  if (!MONGODB_URI) {
    throw new Error("Falta MONGODB_URI en el archivo .env");
  }

  await mongoose.connect(MONGODB_URI);

  console.log("\n==============================================");
  console.log(" FUTEAR — FIX PLAYER ACHIEVEMENT REVIEW");
  console.log("==============================================");
  console.log(
    APPLY_CHANGES
      ? "MODO: APLICAR CAMBIOS"
      : "MODO: DIAGNÓSTICO — SIN ESCRITURAS",
  );

  const filter = {
    "achievements.needsReview": true,
  };

  const totalPlayers = await Player.countDocuments(filter);

  console.log(
    `\nJugadores con al menos un título marcado para revisión: ${totalPlayers}`,
  );

  if (totalPlayers === 0) {
    console.log("No hay jugadores que necesiten esta corrección.");
    return;
  }

  let scannedPlayers = 0;
  let modifiedPlayers = 0;
  let correctedTitles = 0;

  const cursor = Player.find(filter)
    .select("_id name fullName shortName achievements")
    .lean()
    .cursor({ batchSize: BATCH_SIZE });

  let operations = [];

  for await (const player of cursor) {
    scannedPlayers++;

    const achievements = player.achievements ?? [];

    const pendingTitles = achievements.filter(
      (achievement) => achievement?.needsReview === true,
    );

    if (!pendingTitles.length) continue;

    correctedTitles += pendingTitles.length;

    const playerName =
      player.name ?? player.fullName ?? player.shortName ?? String(player._id);

    console.log(
      `[${scannedPlayers}/${totalPlayers}] ${playerName}: ` +
        `${pendingTitles.length} títulos para corregir`,
    );

    if (!APPLY_CHANGES) continue;

    operations.push({
      updateOne: {
        filter: { _id: player._id },
        update: {
          $set: {
            "achievements.$[achievement].needsReview": false,
          },
        },
        arrayFilters: [
          {
            "achievement.needsReview": true,
          },
        ],
      },
    });

    if (operations.length >= BATCH_SIZE) {
      const result = await Player.bulkWrite(operations, {
        ordered: false,
      });

      modifiedPlayers += result.modifiedCount ?? 0;
      operations = [];
    }
  }

  if (APPLY_CHANGES && operations.length > 0) {
    const result = await Player.bulkWrite(operations, {
      ordered: false,
    });

    modifiedPlayers += result.modifiedCount ?? 0;
  }

  console.log("\n==============================================");
  console.log(" RESULTADO");
  console.log("==============================================");
  console.log(`Jugadores examinados: ${scannedPlayers}`);
  console.log(`Títulos marcados para corregir: ${correctedTitles}`);

  if (APPLY_CHANGES) {
    console.log(`Jugadores modificados: ${modifiedPlayers}`);

    const remaining = await Player.countDocuments(filter);

    console.log(
      `Jugadores que todavía tienen títulos con needsReview=true: ${remaining}`,
    );

    if (remaining === 0) {
      console.log("\nCorrección completada correctamente.");
    } else {
      console.warn(
        "\nTodavía quedan jugadores por revisar. Ejecutá el script nuevamente.",
      );
    }
  } else {
    console.log("\nDiagnóstico terminado. No se modificó ningún documento.");
    console.log(
      "Si los resultados son correctos, cambiá APPLY_CHANGES a true.",
    );
  }
}

main()
  .catch((error) => {
    console.error("\nError al corregir los títulos de los jugadores:", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await mongoose.disconnect();
  });
