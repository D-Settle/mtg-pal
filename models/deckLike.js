const mongoose = require("mongoose");

const Schema = mongoose.Schema;

// One user liking a deck. Kept apart from the deck so a like doesn't
// change the deck's "last updated" time.
const DeckLikeSchema = new Schema(
    {
        deck: { type: Schema.Types.ObjectId, ref: "Deck", required: true },
        user: { type: Schema.Types.ObjectId, ref: "User", required: true }
    },
    { timestamps: { createdAt: true, updatedAt: false } }
);

// A user can like a deck only once; also counts a deck's likes.
DeckLikeSchema.index({ deck: 1, user: 1 }, { unique: true });

module.exports = mongoose.model("DeckLike", DeckLikeSchema);
