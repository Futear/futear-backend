import mongoose from "mongoose";

const { Schema, model, models } = mongoose;

const TitleReferenceSchema = new Schema(
  {
    titleId: {
      type: Schema.Types.ObjectId,
      ref: "Title",
    },

    titleName: String,

    season: String,

    competitionId: {
      type: Schema.Types.ObjectId,
      ref: "Competition",
    },
  },
  { _id: false },
);

const AwardReferenceSchema = new Schema(
  {
    awardId: {
      type: Schema.Types.ObjectId,
      ref: "Award",
    },

    awardName: String,

    season: String,
  },
  { _id: false },
);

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

export const Club = models.Club || model("Club", ClubSchema);

export default Club;
