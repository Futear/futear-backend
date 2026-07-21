import Club from "../../models/Club.js";
import { getTTLForPeriod } from "../../utils/periodHelpers.js";

export const getClubsDataset = async (req, res) => {
  try {
    const clubs = await Club.find(
      {
        probability: { $gte: 0.1 },
      },
      {
        name: 1,
        shortName: 1,
        logoUrl: 1,
        country: 1,
        leagueId: 1,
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
      clubs,
    });
  } catch (error) {
    console.error("[getClubsDataset]", error.message);

    return res.status(500).json({
      error: "Error al obtener clubs",
    });
  }
};
