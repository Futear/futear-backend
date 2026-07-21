import Competition from "../../models/Competition.js";
import { getTTLForPeriod } from "../../utils/periodHelpers.js";

export const getCompetitionsDataset = async (req, res) => {
  try {
    const competitions = await Competition.find(
      {
        type: "league",
        probability: { $gte: 0.1 },
      },
      {
        name: 1,
        country: 1,
        logoUrl: 1,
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
      competitions,
    });
  } catch (error) {
    console.error("[getCompetitionsDataset]", error.message);

    return res.status(500).json({
      error: "Error al obtener competitions",
    });
  }
};
