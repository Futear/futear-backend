import mongoose from "mongoose";

const { Schema, model, models } = mongoose;

const GameContentSchema = new Schema(
  {
    /* =========================================================
       RELACIÓN CON EL JUEGO
    ========================================================= */

    gameType: {
      type: String,
      required: true,
      lowercase: true,
      index: true,
    },

    /* =========================================================
       CONTEXTO DONDE SE USA EL CONTENIDO

       global      = contenido global
       club        = contenido de un club
       competition = contenido de una competición
       country     = contenido de una selección
    ========================================================= */

    context: {
      type: String,
      enum: ["global", "club", "competition", "country"],
      default: "global",
      index: true,
    },

    /*
     * ID del documento/configuración del scope.
     *
     * IMPORTANTE:
     * Este NO es necesariamente el ID de Club,
     * Competition o NationalTeam.
     */
    scopeId: {
      type: Schema.Types.ObjectId,
      default: null,
      index: true,
    },

    /*
     * ID REAL de la entidad a la que pertenece el scope.
     *
     * club         -> Club._id
     * competition  -> Competition._id
     * country      -> NationalTeam._id
     *
     * Para global:
     * -> null
     *
     * Este campo evita tener que resolver:
     *
     * scopeId -> Scope -> entityId
     *
     * especialmente porque actualmente no existe un
     * modelo Scope en backend.
     */
    scopeEntityId: {
      type: Schema.Types.ObjectId,
      default: null,
      index: true,
    },

    /* =========================================================
       ORDEN & ROTACIÓN
    ========================================================= */

    /*
     * Orden explícito dentro del gameType.
     *
     * Se utiliza para:
     * - rotación secuencial
     * - drag & drop en admin
     * - determinar qué contenido sigue
     */
    order: {
      type: Number,
      required: true,
      index: true,
    },

    /*
     * Permite desactivar contenido sin eliminarlo.
     */
    enabled: {
      type: Boolean,
      default: true,
      index: true,
    },

    /* =========================================================
       DATOS DEL CONTENIDO
    ========================================================= */

    /*
     * Payload libre según gameType.
     *
     * Ejemplos:
     *
     * player:
     * {
     *   playerId,
     *   words
     * }
     *
     * career:
     * {
     *   playerId,
     *   careerHistory
     * }
     *
     * shirt:
     * {
     *   shirtId
     * }
     *
     * etc.
     */
    payload: {
      type: Schema.Types.Mixed,
      required: true,
    },

    /*
     * Tags opcionales para filtrado/admin.
     */
    tags: {
      type: [String],
      default: [],
      index: true,
    },
  },
  {
    timestamps: true,
  },
);

/* =========================================================
   ÍNDICES
========================================================= */

/*
 * Índice principal para obtener contenidos
 * de un scope ordenados.
 */
GameContentSchema.index({
  gameType: 1,
  context: 1,
  enabled: 1,
  scopeId: 1,
  order: 1,
});

/*
 * Índice para resolver rápidamente por entidad real.
 *
 * Ejemplo:
 *
 * context = club
 * scopeEntityId = Club._id
 */
GameContentSchema.index({
  gameType: 1,
  context: 1,
  enabled: 1,
  scopeEntityId: 1,
  order: 1,
});

/*
 * Índice adicional útil cuando necesitamos distinguir
 * completamente scope + entidad.
 */
GameContentSchema.index({
  context: 1,
  scopeId: 1,
  scopeEntityId: 1,
  gameType: 1,
  order: 1,
});

export default models.GameContent || model("GameContent", GameContentSchema);
