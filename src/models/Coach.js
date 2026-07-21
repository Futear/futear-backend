import mongoose from "mongoose";
const { Schema, model, models } = mongoose;

/* ================= SUBSCHEMAS ================= */

const CareerHistorySchema = new Schema(
  {
    clubId: { type: Schema.Types.ObjectId, ref: "Club" },
    clubName: String,
    country: String,
    league: String,
    fromDate: Date,
    toDate: Date,
  },
  { _id: false }
);

const ClubStatsSchema = new Schema(
  {
    clubId: { type: Schema.Types.ObjectId, ref: "Club" },
    clubName: String,
    matches: { type: Number, default: 0 },
    wins: { type: Number, default: 0 },
    draws: { type: Number, default: 0 },
    losses: { type: Number, default: 0 },
    titlesWon: { type: Number, default: 0 },
  },
  { _id: false }
);

const NationalTeamStatsSchema = new Schema(
  {
    country: String,
    flagImage: String,
    matches: { type: Number, default: 0 },
    tournaments: { type: Number, default: 0 },
    titlesWon: { type: Number, default: 0 },
  },
  { _id: false }
);

const TitleReferenceSchema = new Schema(
  {
    titleId: { type: Schema.Types.ObjectId, ref: "Title" },
    titleName: String,
    season: String,
    competitionId: { type: Schema.Types.ObjectId, ref: "Competition" },
  },
  { _id: false }
);

const AwardReferenceSchema = new Schema(
  {
    awardId: { type: Schema.Types.ObjectId, ref: "Award" },
    awardName: String,
    season: String,
    type: { type: String, enum: ["coach", "club"] },
  },
  { _id: false }
);

/* ================= COACH ================= */

const CoachSchema = new Schema(
  {
    /* ===== Identidad ===== */
    fullName: { type: String, required: true },
    shortName: String,

    aliases: {
      type: [String],
      default: [],
    },

    birthdate: Date,

    // 🔥 ALINEADO CON PLAYER
    nationalities: {
      type: [
        {
          country: String,
          flagImage: String,
        },
      ],
      default: [],
    },

    /* ===== Imágenes ===== */
    profileImage: String,
    actionImage: String,

    /* ===== Carrera ===== */
    careerHistory: {
      type: [CareerHistorySchema],
      default: [],
    },

    clubStats: {
      type: [ClubStatsSchema],
      default: [],
    },

    nationalTeamStats: {
      type: [NationalTeamStatsSchema],
      default: [],
    },

    /* ===== Logros ===== */
    titles: {
      type: [TitleReferenceSchema],
      default: [],
    },

    awards: {
      type: [AwardReferenceSchema],
      default: [],
    },

    /* ===== Totales ===== */
    totals: {
      matches: { type: Number, default: 0 },
      wins: { type: Number, default: 0 },
      draws: { type: Number, default: 0 },
      losses: { type: Number, default: 0 },
      titlesWon: { type: Number, default: 0 },
    },
  },
  { timestamps: true }
);

/* ================= INDEXES ================= */

CoachSchema.index({
  fullName: "text",
  shortName: "text",
  aliases: "text",
});

export const Coach = models.Coach || model("Coach", CoachSchema);
export default Coach;
