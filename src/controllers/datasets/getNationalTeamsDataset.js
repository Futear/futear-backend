// controllers/datasets/getNationalTeamsDataset.js

import NationalTeam from "../../models/NationalTeam.js";
import { getTTLForPeriod } from "../../utils/periodHelpers.js";

export const getNationalTeamsDataset = async (req, res) => {
  try {
    const nationalTeams = await NationalTeam.find(
      {},
      {
        name: 1,
        shortName: 1,
        country: 1,
        code: 1,
        confederation: 1,
        logoUrl: 1,
        flagImage: 1,
        probability: 1,
      },
    ).lean();

    const ttl = getTTLForPeriod("weekly");

    res.setHeader(
      "Cache-Control",
      `public, max-age=${ttl}, stale-while-revalidate=86400`,
    );

    return res.json({
      version: 1,
      updatedAt: Date.now(),
      nationalTeams,
    });
  } catch (error) {
    console.error("[getNationalTeamsDataset]", error.message);

    return res.status(500).json({
      error: "Error al obtener national teams",
    });
  }
};
