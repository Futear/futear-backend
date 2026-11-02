import mongoose from "mongoose";

const { Schema, model, models } = mongoose;

/* ================= IMAGE VARIANTS ================= */

const AchievementImageVariantSchema = new Schema(
  {
    name: {
      type: String,
      trim: true,
    },

    image: {
      type: String,
      required: true,
      trim: true,
    },

    fromYear: {
      type: Number,
      min: 1800,
      max: 2200,
    },

    toYear: {
      type: Number,
      min: 1800,
      max: 2200,
    },

    notes: {
      type: String,
      trim: true,
    },
  },
  { _id: false },
);

/* ================= ACHIEVEMENT ================= */

const AchievementSchema = new Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
    },

    shortName: {
      type: String,
      trim: true,
    },

    slug: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      lowercase: true,
    },

    aliases: {
      type: [String],
      default: [],
    },

    // Nombres originales recibidos de Transfermarkt.
    transfermarktNames: {
      type: [String],
      default: [],
    },

    category: {
      type: String,
      enum: [
        "individual_award",
        "top_scorer",
        "team_title",
        "individual_record",
        "other",
      ],
      default: "other",
      required: true,
    },

    description: {
      type: String,
      trim: true,
    },

    // Relevancia general del logro dentro del fútbol.
    // No está vinculada a ningún juego o funcionalidad específica.
    importance: {
      type: Number,
      min: 0,
      max: 100,
      default: 50,
      index: true,
    },

    // Imagen predeterminada o de respaldo.
    image: {
      type: String,
      trim: true,
    },

    // Variantes históricas del diseño del trofeo o premio.
    imageVariants: {
      type: [AchievementImageVariantSchema],
      default: [],
    },

    // Competición principal relacionada, si corresponde.
    competitionId: {
      type: Schema.Types.ObjectId,
      ref: "Competition",
      default: null,
    },

    relatedCompetitionIds: {
      type: [
        {
          type: Schema.Types.ObjectId,
          ref: "Competition",
        },
      ],
      default: [],
    },

    enabled: {
      type: Boolean,
      default: true,
    },

    needsReview: {
      type: Boolean,
      default: false,
    },

    source: {
      type: String,
      default: "transfermarkt",
      trim: true,
    },

    notes: {
      type: String,
      trim: true,
    },
  },
  {
    timestamps: true,
  },
);

/* ================= INDEXES ================= */

AchievementSchema.index({
  category: 1,
  enabled: 1,
});

AchievementSchema.index({
  aliases: 1,
});

AchievementSchema.index({
  transfermarktNames: 1,
});

AchievementSchema.index({
  competitionId: 1,
});

AchievementSchema.index({
  relatedCompetitionIds: 1,
});

AchievementSchema.index({
  enabled: 1,
  importance: -1,
});

/* ================= EXPORT ================= */

export const Achievement =
  models.Achievement || model("Achievement", AchievementSchema);

export default Achievement;
