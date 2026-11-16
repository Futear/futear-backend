import dotenv from "dotenv";

dotenv.config({ override: true });
import express from "express";
import cookieParser from "cookie-parser";
import cors from "cors";
import compression from "compression";

import connectDB from "./config/db.js";

import gameContentRoutes from "./routes/gameContentRoutes.js";
import datasetsRoutes from "./routes/datasetsRoutes.js";
import searchRoutes from "./routes/searchRoutes.js";
import coachSearchRoutes from "./routes/coachSearchRoutes.js";

import { createEmergencyRateLimiter } from "./middleware/rateLimit.js";

const app = express();

connectDB();

app.set("trust proxy", 1);

const DEBUG = process.env.DEBUG_LOGS === "true";

const allowedOrigins = (
  process.env.ALLOWED_ORIGINS || "http://localhost:3000,http://localhost:3001"
)
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

app.use(
  cors({
    origin: allowedOrigins,
    credentials: true,
  }),
);

app.use(cookieParser());

app.use(
  compression({
    level: 6,
    threshold: 1024,
    filter: (req, res) => {
      if (req.headers["x-no-compression"]) {
        return false;
      }

      return compression.filter(req, res);
    },
  }),
);

app.use(express.json());

app.use((req, res, next) => {
  if (DEBUG) {
    console.log(`[API] ${req.method} ${req.path}`);
  }

  next();
});

/* ========================================================
   Rate limit de emergencia (capa 2, en memoria): protege
   el origen de solicitudes directas a Railway que eviten
   Cloudflare. Complementa los bindings de los Workers
   (capa 1). DESACTIVADO por defecto (RATE_LIMIT_MODE=off).
   No activar enforce sin resolver el riesgo de la IP de
   salida compartida de Cloudflare (ver docs del middleware).
======================================================== */
app.use(createEmergencyRateLimiter());

app.use("/api/players", searchRoutes);

app.use("/api/coaches", coachSearchRoutes);

app.use("/api/datasets", datasetsRoutes);

app.use("/api/game-contents", gameContentRoutes);

app.get("/", (req, res) => {
  res.send("🚀 Futear Backend");
});

app.use((req, res) => {
  if (DEBUG) {
    console.log(`[404] ${req.method} ${req.path}`);
  }

  res.status(404).json({
    error: "Route not found",
  });
});

app.use((err, req, res, next) => {
  console.error("[SERVER ERROR]", {
    message: err.message,
    path: req.path,
    method: req.method,
  });

  res.status(500).json({
    error: "Internal server error",
  });
});

export default app;
