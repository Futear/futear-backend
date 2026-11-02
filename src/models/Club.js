import mongoose from "mongoose";

const { Schema, model, models } = mongoose;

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

    // Temporada, por ejemplo "2022/23" o "2023".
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

/* ================= CLUB ================= */

const ClubSchema = new Schema(
  {
    name: {
      type: String,
      required: true,
    },

    shortName: String,

    aliases: {
      type: [String],
      default: [],
    },

    slug: {
      type: String,
      unique: true,
      sparse: true,
    },

    country: {
      name: String,
      code: String,
      flagImage: String,
    },

    confederation: {
      type: String,
      enum: ["UEFA", "CONMEBOL", "CONCACAF", "CAF", "AFC", "OFC"],
    },

    city: String,

    foundedYear: Number,

    colors: {
      type: [String],
      default: [],
    },

    leagueId: {
      type: Schema.Types.ObjectId,
      ref: "Competition",
    },

    stadiumId: {
      type: Schema.Types.ObjectId,
      ref: "Stadium",
    },

    coachId: {
      type: Schema.Types.ObjectId,
      ref: "Coach",
    },

    logoUrl: String,

    actionImage: String,

    transfermarktId: {
      type: String,
      unique: true,
      sparse: true,
    },

    // Títulos obtenidos por este club.
    achievements: {
      type: [EntityAchievementSchema],
      default: [],
    },

    totalPoints: {
      type: Number,
      default: 0,
    },

    membersCount: {
      type: Number,
      default: 0,
    },

    probability: {
      type: Number,
      min: 0,
      max: 1,
      default: 1,
    },
  },
  { timestamps: true },
);

/* ================= INDEXES ================= */

ClubSchema.index({
  country: 1,
  leagueId: 1,
});

ClubSchema.index(
  { transfermarktId: 1 },
  {
    unique: true,
    sparse: true,
  },
);

ClubSchema.index({
  "achievements.achievementId": 1,
});

ClubSchema.index({
  "achievements.name": 1,
});

/* ================= EXPORT ================= */

export const Club = models.Club || model("Club", ClubSchema);

export default Club;
