import mongoose from "mongoose";

const { Schema, model, models } = mongoose;

/* ================= HELPERS ================= */

function normalizeSearch(text) {
  return (text || "")
    .toString()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s]/gi, "")
    .toLowerCase()
    .trim();
}

/* ================= ACHIEVEMENTS ================= */

const PlayerAchievementDetailSchema = new Schema(
  {
    seasonId: {
      type: String,
      trim: true,
    },

    seasonName: {
      type: String,
      trim: true,
    },

    seasonYear: {
      type: Number,
      min: 1800,
      max: 2200,
    },

    entityType: {
      type: String,
      enum: ["club", "nationalTeam", "competition", "other"],
      default: "other",
    },

    clubId: {
      type: Schema.Types.ObjectId,
      ref: "Club",
      default: null,
    },

    nationalTeamId: {
      type: Schema.Types.ObjectId,
      ref: "NationalTeam",
      default: null,
    },

    competitionId: {
      type: Schema.Types.ObjectId,
      ref: "Competition",
      default: null,
    },

    // Nombre original de la entidad, aunque no esté en nuestra DB.
    entityName: {
      type: String,
      trim: true,
    },

    // ID original de Transfermarkt de club, selección o competición.
    transfermarktEntityId: {
      type: String,
      trim: true,
    },

    // Conserva información adicional recibida de la fuente.
    sourceData: {
      type: Schema.Types.Mixed,
      default: undefined,
    },
  },
  { _id: false },
);

const PlayerAchievementSchema = new Schema(
  {
    achievementId: {
      type: Schema.Types.ObjectId,
      ref: "Achievement",
      default: null,
    },

    // Título original recibido de Transfermarkt.
    sourceTitle: {
      type: String,
      required: true,
      trim: true,
    },

    achievementName: {
      type: String,
      trim: true,
    },

    count: {
      type: Number,
      min: 0,
      default: 0,
    },

    details: {
      type: [PlayerAchievementDetailSchema],
      default: [],
    },

    sourceData: {
      type: Schema.Types.Mixed,
      default: undefined,
    },

    needsReview: {
      type: Boolean,
      default: false,
    },
  },
  { _id: false },
);

/* ================= SUBSCHEMAS ================= */

const CareerHistorySchema = new Schema(
  {
    clubId: {
      type: Schema.Types.ObjectId,
      ref: "Club",
    },

    country: String,

    leagueId: {
      type: Schema.Types.ObjectId,
      ref: "Competition",
    },

    fromDate: Date,

    toDate: Date,
  },
  { _id: false },
);

const ClubStatsSchema = new Schema(
  {
    clubId: {
      type: Schema.Types.ObjectId,
      ref: "Club",
    },

    participations: {
      type: Number,
      default: 0,
    },

    appearances: {
      type: Number,
      default: 0,
    },

    goals: {
      type: Number,
      default: 0,
    },

    assists: {
      type: Number,
      default: 0,
    },

    yellowCards: {
      type: Number,
      default: 0,
    },

    redCards: {
      type: Number,
      default: 0,
    },

    minutesPlayed: {
      type: Number,
      default: 0,
    },

    cleanSheets: {
      type: Number,
      default: 0,
    },

    goalsConceded: {
      type: Number,
      default: 0,
    },

    penaltyGoals: {
      type: Number,
      default: 0,
    },

    penaltyMissed: {
      type: Number,
      default: 0,
    },

    penaltySaves: {
      type: Number,
      default: 0,
    },

    ownGoals: {
      type: Number,
      default: 0,
    },

    secondYellowRedCards: {
      type: Number,
      default: 0,
    },

    actionImage: String,
  },
  { _id: false },
);

const NationalStatsSchema = new Schema(
  {
    nationalTeamId: {
      type: Schema.Types.ObjectId,
      ref: "NationalTeam",
    },

    participations: {
      type: Number,
      default: 0,
    },

    appearances: {
      type: Number,
      default: 0,
    },

    goals: {
      type: Number,
      default: 0,
    },

    assists: {
      type: Number,
      default: 0,
    },

    yellowCards: {
      type: Number,
      default: 0,
    },

    redCards: {
      type: Number,
      default: 0,
    },

    minutesPlayed: {
      type: Number,
      default: 0,
    },

    cleanSheets: {
      type: Number,
      default: 0,
    },

    goalsConceded: {
      type: Number,
      default: 0,
    },

    penaltyGoals: {
      type: Number,
      default: 0,
    },

    penaltyMissed: {
      type: Number,
      default: 0,
    },

    penaltySaves: {
      type: Number,
      default: 0,
    },

    ownGoals: {
      type: Number,
      default: 0,
    },

    secondYellowRedCards: {
      type: Number,
      default: 0,
    },

    actionImage: String,
  },
  { _id: false },
);

const CompetitionStatsSchema = new Schema(
  {
    competitionId: {
      type: Schema.Types.ObjectId,
      ref: "Competition",
    },

    scope: {
      type: String,
      enum: ["club", "national"],
      required: true,
    },

    participations: Number,
    appearances: Number,
    goals: Number,
    assists: Number,
    yellowCards: Number,
    redCards: Number,
    minutesPlayed: Number,
    cleanSheets: Number,
    goalsConceded: Number,
    penaltyGoals: Number,
    penaltyMissed: Number,
    penaltySaves: Number,
    ownGoals: Number,
    secondYellowRedCards: Number,

    actionImage: String,
  },
  { _id: false },
);

const MarketValueSchema = new Schema(
  {
    currentValue: Number,
    peakValue: Number,

    currency: {
      type: String,
      default: "EUR",
    },

    lastUpdate: Date,
  },
  { _id: false },
);

const CurrentClubSchema = new Schema(
  {
    clubId: {
      type: Schema.Types.ObjectId,
      ref: "Club",
    },

    leagueId: {
      type: Schema.Types.ObjectId,
      ref: "Competition",
    },
  },
  { _id: false },
);

/* ================= PLAYER ================= */

const PlayerSchema = new Schema(
  {
    fullName: {
      type: String,
      required: true,
    },

    shortName: String,

    aliases: {
      type: [String],
      default: [],
    },

    transfermarktId: String,

    searchName: String,

    popularity: {
      type: Number,
      default: 0,
    },

    birthdate: Date,

    debutDate: Date,

    retirementDate: Date,

    nationalities: {
      type: [
        {
          _id: false,
          name: String,
          code: String,
          flagImage: String,
        },
      ],
      default: [],
    },

    positions: {
      type: [String],
      enum: [
        "PO",
        "CT",
        "LD",
        "LI",
        "MCD",
        "MC",
        "MD",
        "MI",
        "MO",
        "ED",
        "EI",
        "SD",
        "DC",
      ],
    },

    dominantFoot: {
      type: String,
      enum: ["right", "left", "both"],
    },

    height: Number,

    marketValue: MarketValueSchema,

    profileImage: String,

    actionImage: String,

    currentClub: CurrentClubSchema,

    careerHistory: {
      type: [CareerHistorySchema],
      default: [],
    },

    clubStats: {
      type: [ClubStatsSchema],
      default: [],
    },

    nationalStats: {
      type: [NationalStatsSchema],
      default: [],
    },

    competitionStats: {
      type: [CompetitionStatsSchema],
      default: [],
    },

    achievements: {
      type: [PlayerAchievementSchema],
      default: [],
    },

    totals: {
      appearances: Number,
      goals: Number,
      assists: Number,
      yellowCards: Number,
      redCards: Number,
      minutesPlayed: Number,
      cleanSheets: Number,
      goalsConceded: Number,
      penaltyGoals: Number,
      penaltyMissed: Number,
      ownGoals: Number,
      secondYellowRedCards: Number,
    },
  },
  { timestamps: true },
);

/* ================= HOOKS ================= */

PlayerSchema.pre("save", function (next) {
  const base = [this.fullName, this.shortName, ...(this.aliases || [])].join(
    " ",
  );

  this.searchName = normalizeSearch(base);

  next();
});

/* ================= INDEXES ================= */

PlayerSchema.index({
  searchName: 1,
  popularity: -1,
});

PlayerSchema.index({
  "currentClub.clubId": 1,
});

PlayerSchema.index({
  fullName: "text",
  shortName: "text",
  aliases: "text",
});

PlayerSchema.index(
  { transfermarktId: 1 },
  {
    unique: true,
    sparse: true,
  },
);

PlayerSchema.index({
  "achievements.achievementId": 1,
});

PlayerSchema.index({
  "achievements.sourceTitle": 1,
});

/* ================= EXPORT ================= */

export const Player = models.Player || model("Player", PlayerSchema);

export default Player;
