import express from "express";
import { resolveBatchGameContent } from "../controllers/gameContentController.js";

const router = express.Router();

router.get("/batch", resolveBatchGameContent);

export default router;
