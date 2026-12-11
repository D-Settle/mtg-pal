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
    }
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

module.exports = mongoose.model("User", UserSchema);
