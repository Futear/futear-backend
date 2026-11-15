import express from "express";

import { Coach } from "../models/Coach.js";

import { normalize, escapeRegex, getMatchScore } from "./searchRoutes.js";

const router = express.Router();

/* =========================================================
   COACH SEARCH — GET /api/coaches/search?q=...

   Consumido por el Player Search Worker cuando el frontend
   busca con type=coach (autocomplete de DT en juegos team-*
   y top de los scopes global/mundial).

   CONTRATO:
     - Exitoso SIEMPRE devuelve un arreglo JSON ([] incluido).
     - Sin coincidencias: HTTP 200 + [].
     - Error interno: HTTP 500 + [] (igual que players).
     - q con menos de 2 caracteres: HTTP 200 + [] (mismo
       minimo que /api/players/search; el frontend global ya
       corta en 3 antes de llamar al Worker).
     - q de mas de 100 caracteres o no-string: HTTP 200 + []
       SIN consultar la DB (el Worker limita a 100; el
       limite aca es compatible y evita regex gigantes).

   CAMPOS REALES del modelo Coach (NO existen popularity ni
   searchName en Coach): fullName (required), shortName,
   aliases (array), profileImage, nationalities.

   El autocomplete usa fullName || shortName como label y el
   juego (top / team-*) matchea la seleccion por _id contra
   datasets.coaches.
========================================================= */

/* Documentos examinados antes del ranking en memoria. */
const MAX_DB_RESULTS = 50;

/* Respuesta final, igual que /api/players/search. */
const MAX_RESPONSE_RESULTS = 10;

/* Longitud maxima de q (raw, antes de normalizar). El
   Worker ya limita a 100 caracteres; este limite backend es
   compatible y evita consultas con regex gigantes. */
const MAX_QUERY_LENGTH = 100;

/* =========================================================
   FILTRO SIN DIFERENCIAR TILDES

   normalize() deja q en [a-z0-9\s] (minusculas, SIN
   acentos). Pero $regex /i sobre los campos ORIGINALES del
   modelo distingue tildes: "jose" NO matchea "Jose".

   Solucion sin campos ni indices nuevos: cada vocal de q
   se expande a una clase que incluye sus variantes con
   tilde. "jose" -> "j[oóòöôõ]s[eéèëê]" matchea "Jose" y
   "José". El case lo resuelve la opcion "i".

   NOTA: la ñ SI se pliega a n. El Worker y este backend
   normalizan con NFD sin marcas combinantes:
   "Pena" -> "pena". La ñ se destruye ANTES de construir
   el regex, asi que n -> [nñ], igual que el scoring.
========================================================= */

const ACCENT_CLASSES = {
  a: "[aáàäâãå]",
  e: "[eéèëê]",
  i: "[iíìïî]",
  n: "[nñ]",
  o: "[oóòöôõ]",
  u: "[uúùüû]",
};

function buildAccentInsensitiveRegexSource(normalizedQuery) {
  let source = "";

  for (const char of normalizedQuery) {
    source += ACCENT_CLASSES[char] ?? escapeRegex(char);
  }

  return source;
}

router.get("/search", async (req, res) => {
  const rawQuery = req.query.q;

  /* =====================================================
     VALIDACION DEFENSIVA DE q
       - No-string (array de ?q=a&q=b, objeto, numero):
         invalido -> [] sin consultar la DB.
       - Longitud raw > 100: [] sin consultar la DB.
    ===================================================== */

  if (typeof rawQuery !== "string") {
    return res.json([]);
  }

  if (rawQuery.trim().length < 2 || rawQuery.length > MAX_QUERY_LENGTH) {
    return res.json([]);
  }

  const q = normalize(rawQuery);

  if (!q) {
    return res.json([]);
  }

  try {
    const regexSource = buildAccentInsensitiveRegexSource(q);

    /* =====================================================
       MATCH sobre los campos reales del modelo, sin
       diferenciar tildes ni mayusculas. Un regex /i sobre
       array (aliases) matchea cualquiera de sus elementos.
    ===================================================== */

    const coaches = await Coach.find({
      $or: [
        { fullName: { $regex: regexSource, $options: "i" } },
        { shortName: { $regex: regexSource, $options: "i" } },
        { aliases: { $regex: regexSource, $options: "i" } },
      ],
    })
      .select("_id fullName shortName profileImage nationalities")
      .limit(MAX_DB_RESULTS)
      .lean();

    /* =====================================================
       RANK — mismo scoring que players (helpers compartidos),
       SIN popularity (Coach no lo tiene). getMatchScore
       normaliza ambos lados (sin tildes): el scoring ya es
       accent-insensitive. El score del coach es el mejor
       match entre su nombre completo, su nombre corto y sus
       alias.
    ===================================================== */

    const ranked = coaches
      .map((coach) => {
        const scores = [
          getMatchScore(coach.fullName, q),
          getMatchScore(coach.shortName, q),
        ].concat(
          (coach.aliases || []).map((alias) => getMatchScore(alias, q)),
        );

        const matchScore = Math.max(...scores);

        if (matchScore <= 0) {
          return null;
        }

        return { ...coach, score: matchScore };
      })
      .filter(Boolean)
      .sort((a, b) => {
        /* Primero score (exact > startsWith > word > contains). */
        if (b.score !== a.score) {
          return b.score - a.score;
        }

        /* En empate, alfabético por shortName/fullName. */
        const aLabel = normalize(a.shortName || a.fullName);
        const bLabel = normalize(b.shortName || b.fullName);

        return aLabel.localeCompare(bLabel);
      })
      .slice(0, MAX_RESPONSE_RESULTS);

    /* =====================================================
       RESPONSE
    ===================================================== */

    return res.json(
      ranked.map((coach) => ({
        _id: coach._id,
        fullName: coach.fullName,
        shortName: coach.shortName || "",
        profileImage: coach.profileImage || null,
        nationalities: coach.nationalities || [],
      })),
    );
  } catch (err) {
    if (process.env.DEBUG_LOGS === "true") {
      console.error("[COACH SEARCH ERROR]", err);
    }

    return res.status(500).json([]);
  }
});

export default router;
