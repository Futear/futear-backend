import mongoose from "mongoose";
const { Schema, model, models } = mongoose;

const GameContentSchema = new Schema(
  {
    /* ======================
     * RELACIÓN CON EL JUEGO
     * ====================== */

    gameType: {
      type: String,
      required: true,
      lowercase: true,
      index: true,
    },

    /**
     * Contexto donde se usa el contenido
     * global = todos
     * club / league / country = scoped
     */
    context: {
      type: String,
      enum: ["global", "club", "competition", "country"],
      default: "global",
      index: true,
    },

    scopeId: {
      type: Schema.Types.ObjectId,
      default: null,
      index: true,
    },

    /* ======================
     * ORDEN & ROTACIÓN
     * ====================== */

    /**
     * Orden explícito dentro del gameType.
     * Se usa para:
     * - rotación secuencial
     * - drag & drop en admin
     * - saber "qué sigue"
     */
    order: {
      type: Number,
      required: true,
      index: true,
    },

    /**
     * Marca si el contenido ya fue usado
     * por el motor de pools
     */

    /**
     * Permite desactivar sin borrar
     */
    enabled: {
      type: Boolean,
      default: true,
      index: true,
    },

    /* ======================
     * DATOS DEL CONTENIDO
     * ====================== */

    /**
     * Payload libre según el gameType:
     * - player → { name, club, image }
     * - shirt → { season, colors }
     * - song → { title, artist }
     * - video → { url, thumbnail }
     */
    payload: {
      type: Schema.Types.Mixed,
      required: true,
    },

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

/* ======================
 * ÍNDICES CLAVE
 * ====================== */

// Para scopes
GameContentSchema.index({
  gameType: 1,
  context: 1,
  enabled: 1,
  scopeId: 1,
  order: 1,
});

export default models.GameContent || model("GameContent", GameContentSchema);
