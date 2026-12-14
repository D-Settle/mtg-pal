const mongoose = require("mongoose");
const {
    DECK_SIZE,
    SIDEBOARD_SIZE,
    MAX_COMMANDERS,
    deckColorIdentity,
    deckCounts
} = require("../services/deckRules");
const { CONDITION_CODES, DEFAULT_CONDITION } = require("../services/conditions");

const Schema = mongoose.Schema;

// A card in a deck: a snapshot of the Scryfall printing that was added,
// with the fields needed to check deck rules and display the deck.
// Cards are matched across printings by oracleId (e.g. for singleton).
const DeckCardSchema = new Schema({
    scryfallId: { type: String, required: true },
    oracleId: { type: String, required: true },
    name: { type: String, required: true },

    manaCost: { type: String, default: "" },
    manaValue: { type: Number, default: 0 },
    typeLine: { type: String, default: "" },
    oracleText: { type: String, default: "" },
    colorIdentity: { type: [String], default: [] },

    setCode: { type: String, default: "" },
    setName: { type: String, default: "" },
    collectorNumber: { type: String, default: "" },

    finish: {
        type: String,
        enum: {
            values: ["nonfoil", "foil", "etched"],
            message: "{VALUE} is not a valid finish."
        },
        default: "nonfoil"
    },

    // The physical card's condition (services/conditions.js).
    condition: {
        type: String,
        enum: {
            values: CONDITION_CODES,
            message: "{VALUE} is not a valid condition."
        },
        default: DEFAULT_CONDITION
    },

    imageUrl: { type: String, default: "" },
    backImageUrl: { type: String, default: "" },

    // Shown with the art-only thumbnail on the decks page; Scryfall requires
    // crediting the artist wherever only the art crop is shown.
    artist: { type: String, default: "" },

    // More than 1 only for cards exempt from singleton (e.g. basic lands).
    quantity: {
        type: Number,
        default: 1,
        min: [1, "Quantity must be at least 1."],
        validate: {
            validator: Number.isInteger,
            message: "Quantity must be a whole number."
        }
    }
});

// A Commander deck. The deck-building rules (who can be a commander, color
// identity, singleton) live in services/deckRules.js; the schema only
// enforces the hard size limits as a safety net.
const DeckSchema = new Schema(
{
    owner: {
        type: Schema.Types.ObjectId,
        ref: "User",
        required: [true, "Deck owner is required."],
        index: true
    },

    name: {
        type: String,
        required: [true, "Deck name is required."],
        trim: true,
        maxlength: [60, "Deck name must be 60 characters or fewer."]
    },

    commanders: {
        type: [DeckCardSchema],
        validate: {
            validator: commanders => commanders.length <= MAX_COMMANDERS,
            message: `A deck can have at most ${MAX_COMMANDERS} commanders.`
        }
    },

    // The rest of the 100 cards ("the 99").
    mainboard: [DeckCardSchema],

    sideboard: [DeckCardSchema]
},
{
    timestamps: true
}
);

DeckSchema.pre("validate", function () {
    const counts = deckCounts(this);

    if (counts.total > DECK_SIZE) {
        this.invalidate("mainboard", `A deck can have at most ${DECK_SIZE} cards including commanders.`);
    }

    if (counts.sideboard > SIDEBOARD_SIZE) {
        this.invalidate("sideboard", `The sideboard can hold at most ${SIDEBOARD_SIZE} cards.`);
    }
});

// The combined color identity of the commanders, e.g. ["W", "G"].
DeckSchema.virtual("colorIdentity").get(function () {
    return deckColorIdentity(this);
});

module.exports = mongoose.model("Deck", DeckSchema);
