import express from "express";

import { getClubsDataset } from "../controllers/datasets/getClubsDataset.js";
import { getCompetitionsDataset } from "../controllers/datasets/getCompetitionsDataset.js";
import { getNationalTeamsDataset } from "../controllers/datasets/getNationalTeamsDataset.js";
import { getPlayersDataset } from "../controllers/datasets/getPlayersDataset.js";
import { getCoachesDataset } from "../controllers/datasets/getCoachesDataset.js";

const router = express.Router();

/* =========================
   GLOBAL DATASETS
========================= */

router.get("/clubs", getClubsDataset);

router.get("/competitions", getCompetitionsDataset);

router.get("/nationalTeams", getNationalTeamsDataset);

/* =========================
   SCOPED DATASETS
========================= */

router.get("/players", getPlayersDataset);

router.get("/coaches", getCoachesDataset);

export default router;
