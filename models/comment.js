const mongoose = require("mongoose");

const Schema = mongoose.Schema;

const COMMENT_MAX_LENGTH = 1000;

// A comment on a deck. Its author or the deck's owner can delete it.
const CommentSchema = new Schema(
    {
        deck: { type: Schema.Types.ObjectId, ref: "Deck", required: true },
        author: { type: Schema.Types.ObjectId, ref: "User", required: true },
        body: {
            type: String,
            required: [true, "Write something to comment."],
            trim: true,
            maxlength: [COMMENT_MAX_LENGTH, `Comments can be at most ${COMMENT_MAX_LENGTH} characters.`]
        }
    },
    { timestamps: true }
);

// A deck's comments, newest first.
CommentSchema.index({ deck: 1, createdAt: -1 });

// A user's latest comment (to slow down rapid posting).
CommentSchema.index({ author: 1, createdAt: -1 });

module.exports = mongoose.model("Comment", CommentSchema);
module.exports.COMMENT_MAX_LENGTH = COMMENT_MAX_LENGTH;
