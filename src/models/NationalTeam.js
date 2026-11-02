import mongoose from "mongoose";

const { Schema, model, models } = mongoose;

/* ================= SUBSCHEMAS ================= */

const CountrySchema = new Schema(
  {
    name: String,
    code: String,
    flagImage: String,
  },
  { _id: false },
);

/* ================= ACHIEVEMENTS ================= */

const EntityAchievementSchema = new Schema(
  {
    achievementId: {
      type: Schema.Types.ObjectId,
      ref: "Achievement",
      default: null,
    },

    // Nombre original del título obtenido.
    name: {
      type: String,
      required: true,
      trim: true,
    },

    // Temporada o edición del torneo.
    season: {
      type: String,
      trim: true,
    },

    year: {
      type: Number,
      min: 1800,
      max: 2200,
    },

    count: {
      type: Number,
      min: 1,
      default: 1,
    },

    source: {
      type: String,
      default: "transfermarkt",
      trim: true,
    },

    sourceData: {
      type: Schema.Types.Mixed,
      default: undefined,
    },
  },
  { _id: false },
);

/* ================= NATIONAL TEAM ================= */

const NationalTeamSchema = new Schema(
  {
    name: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },

    shortName: String,

    country: {
      type: CountrySchema,
      default: null,
    },

    code: {
      type: String,
      unique: true,
      sparse: true,
      uppercase: true,
      trim: true,
    },

    confederation: {
      type: String,
      enum: ["UEFA", "CONMEBOL", "CONCACAF", "CAF", "AFC", "OFC"],
    },

    fifaRanking: Number,

    probability: {
      type: Number,
      min: 0,
      max: 1,
      default: 1,
    },

    foundedYear: Number,

    flagImage: String,

    logoUrl: String,

    shirtImage: String,

    stadiumId: {
      type: Schema.Types.ObjectId,
      ref: "Stadium",
      default: null,
    },

    coachId: {
      type: Schema.Types.ObjectId,
      ref: "Coach",
      default: null,
    },

    playersCount: {
      type: Number,
      default: 0,
    },

    // Títulos obtenidos por esta selección.
    achievements: {
      type: [EntityAchievementSchema],
      default: [],
    },

    transfermarktId: {
      type: String,
      unique: true,
      sparse: true,
    },
  },
  {
    timestamps: true,
  },
);

/* ================= INDEXES ================= */

NationalTeamSchema.index({ name: 1 }, { unique: true });

NationalTeamSchema.index({
  country: 1,
});

NationalTeamSchema.index({
  "country.name": 1,
});

NationalTeamSchema.index({
  confederation: 1,
});

NationalTeamSchema.index(
  { transfermarktId: 1 },
  {
    unique: true,
    sparse: true,
  },
);

NationalTeamSchema.index(
  { code: 1 },
  {
    unique: true,
    sparse: true,
  },
);

NationalTeamSchema.index({
  "achievements.achievementId": 1,
});

NationalTeamSchema.index({
  "achievements.name": 1,
});

/* ================= EXPORT ================= */

export const NationalTeam =
  models.NationalTeam || model("NationalTeam", NationalTeamSchema);

export default NationalTeam;
