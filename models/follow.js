const mongoose = require("mongoose");

const Schema = mongoose.Schema;

// One user following another. Kept in its own collection so following
// someone never touches either user's document.
const FollowSchema = new Schema(
    {
        follower: { type: Schema.Types.ObjectId, ref: "User", required: true },
        following: { type: Schema.Types.ObjectId, ref: "User", required: true }
    },
    { timestamps: { createdAt: true, updatedAt: false } }
);

// A user can follow someone only once; also finds who a user follows.
FollowSchema.index({ follower: 1, following: 1 }, { unique: true });

// Finds a user's followers, newest first.
FollowSchema.index({ following: 1, createdAt: -1 });

module.exports = mongoose.model("Follow", FollowSchema);
