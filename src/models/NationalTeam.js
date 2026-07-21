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

    type: String,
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

    titles: {
      type: [TitleReferenceSchema],
      default: [],
    },

    awards: {
      type: [AwardReferenceSchema],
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

NationalTeamSchema.index({
  country: 1,
});

NationalTeamSchema.index({
  confederation: 1,
});

NationalTeamSchema.index({
  "country.name": 1,
});

/* ================= EXPORT ================= */

export const NationalTeam =
  models.NationalTeam || model("NationalTeam", NationalTeamSchema);

export default NationalTeam;
