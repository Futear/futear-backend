import express from "express";
import { resolveBatchGameContent } from "../controllers/gameContentController.js";
import { createContentInternalTokenGuard } from "../middleware/internalToken.js";

const router = express.Router();

/* Solo el batch exige token interno: el resto de la API
   mantiene su comportamiento actual. El guard corre ANTES
   del controlador (rechazo sin consultas ni generacion). */
router.get(
  "/batch",
  createContentInternalTokenGuard(),
  resolveBatchGameContent,
);

export default router;
