const mongoose = require("mongoose");

const Schema = mongoose.Schema;

// Counters a player can have (besides commander damage). A player with 10
// poison counters is out.
const COUNTER_TYPES = ["poison", "energy", "experience", "rad"];

const CountersSchema = new Schema(
    Object.fromEntries(COUNTER_TYPES.map(type => [type, { type: Number, default: 0, min: 0 }])),
    { _id: false }
);

// Someone asking to take over a typed-name seat ("This is me"). The host
// approves or declines.
const ClaimSchema = new Schema(
    {
        user: { type: Schema.Types.ObjectId, ref: "User", required: true },
        username: { type: String, required: true },
        name: { type: String, required: true },
        avatarUrl: { type: String, default: null }
    },
    { _id: false }
);

// How long a game is kept after its last change. Abandoned games are
// deleted by MongoDB (the TTL index on expiresAt).
const KEEP_FOR_MS = 24 * 60 * 60 * 1000;

// A Commander life tracker game shared live (/life/:code). Everyone with
// the code can watch; the host can change anything, and a player who
// signs in as their seat's user can change their own life. A typed-name
// seat can be claimed by its player, once the host approves.
const LiveGameSchema = new Schema(
    {
        // Short, easy to type: letters and digits that can't be mixed up.
        code: { type: String, required: true, unique: true },

        host: { type: Schema.Types.ObjectId, ref: "User", required: true },
        hostUsername: { type: String, required: true },

        players: [
            {
                _id: false,
                name: { type: String, required: true, maxlength: 30 },
                // Set when the seat is an MTG Pal user (they may change
                // their own life). Name and picture are copied when the
                // game is shared.
                user: { type: Schema.Types.ObjectId, ref: "User", default: null },
                username: { type: String, default: null },
                avatarUrl: { type: String, default: null },
                life: { type: Number, required: true },
                counters: { type: CountersSchema, default: () => ({}) },
                // Commander damage taken, by seat: commanderDamage[2] is how
                // much the commander in seat 2 has dealt this player. 21
                // from one commander and they're out.
                commanderDamage: { type: [Number], default: [] },
                // A request to take over this seat, waiting for the host.
                claim: { type: ClaimSchema, default: null }
            }
        ],

        // Changes, oldest first, for Undo. Quick taps on one player by the
        // same person are combined into one change. kind is "life",
        // "commander" (from seat source) or a counter type.
        history: [
            {
                _id: false,
                player: { type: Number, required: true },
                kind: { type: String, default: "life" },
                source: { type: Number, default: null },
                delta: { type: Number, required: true },
                by: { type: Schema.Types.ObjectId, ref: "User", required: true },
                at: { type: Date, required: true }
            }
        ],

        status: { type: String, enum: ["active", "ended"], default: "active" },

        expiresAt: { type: Date, required: true }
    },
    {
        timestamps: true,
        // Two people tapping at once: the second save is retried with the
        // latest game instead of overwriting the first (services/liveGames.js).
        optimisticConcurrency: true
    }
);

LiveGameSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

LiveGameSchema.methods.keepAlive = function () {
    this.expiresAt = new Date(Date.now() + KEEP_FOR_MS);
};

module.exports = mongoose.model("LiveGame", LiveGameSchema);
module.exports.KEEP_FOR_MS = KEEP_FOR_MS;
module.exports.COUNTER_TYPES = COUNTER_TYPES;
