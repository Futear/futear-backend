import mongoose from "mongoose";

const { Schema, model, models } = mongoose;

const CompetitionSchema = new Schema(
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

    aliases: {
      type: [String],
      default: [],
    },

    slug: {
      type: String,
      unique: true,
      sparse: true,
      trim: true,
    },

    type: {
      type: String,
      enum: ["league", "cup", "international", "award"],
      required: true,
    },

    // club | national
    scope: {
      type: String,
      enum: ["club", "national"],
      required: true,
    },

    // domestic | continental | world
    regionType: {
      type: String,
      enum: ["domestic", "continental", "world"],
      default: "domestic",
    },

    country: {
      name: String,
      code: String,
      flagImage: String,
    },

    confederation: {
      type: String,
      enum: ["UEFA", "CONMEBOL", "CONCACAF", "CAF", "AFC", "OFC", "FIFA"],
    },

    competitionLevel: {
      type: Number,
    },

    foundedYear: Number,

    logoUrl: String,

    trophyImage: String,

    actionImage: String,

    transfermarktIds: {
      type: [String],
      default: [],
    },

    probability: {
      type: Number,
      min: 0,
      max: 1,
      default: 1,
    },

    lastChampion: {
      type: Schema.Types.ObjectId,
      ref: "Club",
      default: null,
    },
  },
  {
    timestamps: true,
  },
);

/* ================= INDEXES ================= */

// slug ya tiene índice automático por unique: true + sparse: true

CompetitionSchema.index({
  transfermarktIds: 1,
});

CompetitionSchema.index({
  type: 1,
  scope: 1,
});

CompetitionSchema.index({
  regionType: 1,
});

CompetitionSchema.index({
  scope: 1,
  confederation: 1,
});

CompetitionSchema.index({
  "country.code": 1,
});

CompetitionSchema.index({
  "country.name": 1,
});

export const Competition =
  models.Competition || model("Competition", CompetitionSchema);

export default Competition;
