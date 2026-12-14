const mongoose = require("mongoose");
const passportLocalMongoose = require("passport-local-mongoose");
const Schema = mongoose.Schema;

// passport-local-mongoose adds the username, hash, and salt fields,
// along with register(), authenticate(), and session helpers.
const UserSchema = new Schema(
{
    email: {
        type: String,
        required: [true, "Email is required."],
        unique: true,
        lowercase: true,
        trim: true,
        match: [/^\S+@\S+\.\S+$/, "Please enter a valid email address."]
    },

    // The username with the capitalization the person chose ("Merblez").
    // The username itself is stored in lower case so sign-in ignores case
    // and "Merblez" and "merblez" can't be two accounts; this is only for
    // showing it. Must match the username apart from case.
    displayName: {
        type: String,
        trim: true,
        validate: {
            validator: function (value) {
                // passport-local-mongoose lowercases the username just before
                // saving, after this runs, so compare both in lower case.
                return !value || value.toLowerCase() === String(this.username).toLowerCase();
            },
            message: "Your display name can only change the capitalization of your username."
        }
    },

    // Profile picture: a small square JPEG made in the browser (cropped and
    // shrunk there; shown as a circle). Not loaded with the user on every
    // request; it's served by GET /users/:username/avatar.
    avatar: {
        type: {
            data: Buffer,
            contentType: String
        },
        select: false
    },

    // When the picture last changed (also used to bust browser caches).
    // Unset when there's no picture.
    avatarUpdatedAt: Date
},
{
    timestamps: true
}
);

UserSchema.plugin(passportLocalMongoose.default || passportLocalMongoose, {
    // Stores usernames in lower case so "Dan" and "dan" are the same account.
    usernameLowerCase: true,

    // Lets people sign in with either their username or their email.
    usernameQueryFields: ["email"],

    // Slows down repeated failed logins for an account
    // (exponential backoff, up to 5 minutes).
    limitAttempts: true,

    passwordValidatorAsync: async password => {
        if (!password || password.length < 8) {
            throw new Error("Password must be at least 8 characters.");
        }
    },

    errorMessages: {
        IncorrectPasswordError: "Incorrect username or password.",
        IncorrectUsernameError: "Incorrect username or password.",
        UserExistsError: "That username is already taken."
    }
});

// The name to show: the chosen capitalization, or the username.
UserSchema.virtual("name").get(function () {
    return this.displayName || this.username;
});

// The profile picture's address, or null for the default (initials).
UserSchema.virtual("avatarUrl").get(function () {
    return this.avatarUpdatedAt
        ? `/users/${this.username}/avatar?v=${this.avatarUpdatedAt.getTime()}`
        : null;
});

module.exports = mongoose.model("User", UserSchema);
