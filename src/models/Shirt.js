import mongoose from "mongoose";

const { Schema, model, models } = mongoose;

const ShirtSchema = new Schema(
  {
    ownerType: {
      type: String,
      enum: ["club", "nationalTeam"],
      required: true,
    },

    ownerId: {
      type: Schema.Types.ObjectId,
      required: true,
    },

    /*
     * 🔥 Ej:
     * [2017, 2018]
     * [2022]
     * [1998, 1999, 2000]
     */
    yearsUsed: {
      type: [Number],
      default: [],
      index: true,
    },

    /*
     * 🔥 Competiciones donde se utilizó
     * Champions, World Cup, Euro, etc.
     */
    competitionsUsed: [
      {
        competitionId: {
          type: Schema.Types.ObjectId,
          ref: "Competition",
        },
      },
    ],

    type: {
      type: String,
      enum: [
        "Titular",
        "Suplente",
        "Alternativa",
        "Cuarta",
        "Arquero",
        "Arquero 2",
        "Arquero 3",
        "Entrenamiento",
        "Especial",
      ],
      required: true,
    },

    brand: String,

    sponsors: {
      type: [String],
      default: [],
    },

    /*
     * 🔥 Muy útil para juegos visuales
     */
    colors: {
      type: [String],
      default: [],
    },

    /*
     * 🔥 Retro / remake
     */
    isRetro: {
      type: Boolean,
      default: false,
    },

    images: {
      base: String,

      withBrand: String,

      withBadge: String,

      full: {
        type: [String],
        default: [],
      },
    },

    badgeVariant: {
      type: String,
      enum: ["official", "alternative", null],
      default: null,
    },
  },
  { timestamps: true },
);

/* ================= INDEXES ================= */

ShirtSchema.index({
  ownerType: 1,
  ownerId: 1,
});

ShirtSchema.index({
  yearsUsed: 1,
});

const Shirt = models.Shirt || model("Shirt", ShirtSchema);

export default Shirt;
