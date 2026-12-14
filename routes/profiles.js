const express = require('express');
const User = require('../models/user');
const Deck = require('../models/deck');
const Follow = require('../models/follow');
const rules = require('../services/deckRules');
const { addMissingArtists } = require('../services/deckArtists');
const { likeCounts, respondToToggle } = require('../services/social');
const { isLoggedIn } = require('../middleware');
const { catchAsync, httpError } = require('../utils');

// Mounted at /users. Profiles are public: anyone can see a user's picture,
// when they joined, who they follow and who follows them, and their most
// recently updated decks. Changing the picture is only for the signed-in
// user (the /me/avatar routes); following needs a signed-in user.
const router = express.Router();

const RECENT_DECK_COUNT = 10;

// Most people shown on a Followers or Following page.
const FOLLOW_LIST_SIZE = 200;

// Profile pictures are made in the browser as a small square JPEG
// (public/javascripts/avatarEditor.js). A 256px JPEG is well under this.
const AVATAR_MAX_BYTES = 200 * 1024;
const AVATAR_DATA_URL = /^data:image\/jpeg;base64,([A-Za-z0-9+/]+=*)$/;


// PROFILE PICTURE (the signed-in user's own)

// Saves a new picture, sent as a data URL from the avatar editor.
router.post('/me/avatar', isLoggedIn, catchAsync(async (req, res) => {
    const match = String(req.body?.avatar || '').match(AVATAR_DATA_URL);
    const data = match && Buffer.from(match[1], 'base64');

    // A JPEG starts with the bytes FF D8 FF.
    const isJpeg = data && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;

    if (!isJpeg) {
        req.flash('error', 'That picture could not be saved. Please try another image.');
        return res.redirect(`/users/${req.user.username}`);
    }

    if (data.length > AVATAR_MAX_BYTES) {
        req.flash('error', 'That picture is too large. Please try another image.');
        return res.redirect(`/users/${req.user.username}`);
    }

    await User.updateOne(
        { _id: req.user._id },
        { avatar: { data, contentType: 'image/jpeg' }, avatarUpdatedAt: new Date() }
    );

    req.flash('success', 'Your profile picture was updated.');
    res.redirect(`/users/${req.user.username}`);
}));

// Removes the picture (back to initials).
router.delete('/me/avatar', isLoggedIn, catchAsync(async (req, res) => {
    await User.updateOne(
        { _id: req.user._id },
        { $unset: { avatar: '', avatarUpdatedAt: '' } }
    );

    req.flash('success', 'Your profile picture was removed.');
    res.redirect(`/users/${req.user.username}`);
}));


// PUBLIC PROFILES

// A profile picture. Its address includes ?v=<when it changed>, so browsers
// can keep it until it changes.
router.get('/:username/avatar', catchAsync(async (req, res) => {
    const user = await findUser(req.params.username, '+avatar');

    if (!user.avatar?.data) {
        throw httpError(404, 'No profile picture.');
    }

    res.set({
        'Content-Type': user.avatar.contentType,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': req.query.v
            ? 'public, max-age=31536000, immutable'
            : 'public, max-age=300'
    });

    res.send(user.avatar.data);
}));

// A user's profile: picture, join date, follower counts, and recent decks.
router.get('/:username', catchAsync(async (req, res) => {
    const profile = await findUser(req.params.username);
    const isOwnProfile = Boolean(req.user && profile._id.equals(req.user._id));

    const [decks, deckCount, followerCount, followingCount, isFollowing] = await Promise.all([
        Deck.find({ owner: profile._id })
            .sort({ updatedAt: -1 })
            .limit(RECENT_DECK_COUNT),
        Deck.countDocuments({ owner: profile._id }),
        Follow.countDocuments({ following: profile._id }),
        Follow.countDocuments({ follower: profile._id }),
        req.user && !isOwnProfile
            ? Follow.exists({ follower: req.user._id, following: profile._id })
            : null
    ]);

    const [likes] = await Promise.all([likeCounts(decks), addMissingArtists(decks)]);

    res.render('users/profile', {
        profile,
        deckCount,
        followerCount,
        followingCount,
        isFollowing: Boolean(isFollowing),
        isOwnProfile,
        decks: decks.map(deck => ({
            deck,
            validation: rules.validateDeck(deck),
            likes: likes[deck._id] || 0
        }))
    });
}));


// FOLLOWING

// Visitors' "Sign in to follow" link comes here: signing in returns them to
// this address, which sends them back to the profile.
router.get('/:username/sign-in', isLoggedIn, (req, res) => {
    res.redirect(`/users/${encodeURIComponent(req.params.username)}`);
});

// Follows a user.
router.post('/:username/follow', isLoggedIn, catchAsync(async (req, res) => {
    const profile = await findUser(req.params.username);

    if (profile._id.equals(req.user._id)) {
        throw httpError(400, "You can't follow yourself.");
    }

    await Follow.updateOne(
        { follower: req.user._id, following: profile._id },
        { $setOnInsert: { follower: req.user._id, following: profile._id } },
        { upsert: true }
    );

    respondToToggle(req, res, {
        active: true,
        count: await Follow.countDocuments({ following: profile._id })
    }, `/users/${profile.username}`);
}));

// Unfollows a user.
router.delete('/:username/follow', isLoggedIn, catchAsync(async (req, res) => {
    const profile = await findUser(req.params.username);

    await Follow.deleteOne({ follower: req.user._id, following: profile._id });

    respondToToggle(req, res, {
        active: false,
        count: await Follow.countDocuments({ following: profile._id })
    }, `/users/${profile.username}`);
}));

// The people following a user, newest first.
router.get('/:username/followers', catchAsync(async (req, res) => {
    const profile = await findUser(req.params.username);

    const [follows, total] = await Promise.all([
        Follow.find({ following: profile._id })
            .sort({ createdAt: -1 })
            .limit(FOLLOW_LIST_SIZE)
            .populate('follower', 'username displayName avatarUpdatedAt'),
        Follow.countDocuments({ following: profile._id })
    ]);

    res.render('users/follows', {
        profile,
        title: 'Followers',
        people: follows.map(follow => follow.follower).filter(Boolean),
        total,
        emptyMessage: `No one follows ${profile.name} yet.`
    });
}));

// The people a user follows, newest first.
router.get('/:username/following', catchAsync(async (req, res) => {
    const profile = await findUser(req.params.username);

    const [follows, total] = await Promise.all([
        Follow.find({ follower: profile._id })
            .sort({ createdAt: -1 })
            .limit(FOLLOW_LIST_SIZE)
            .populate('following', 'username displayName avatarUpdatedAt'),
        Follow.countDocuments({ follower: profile._id })
    ]);

    res.render('users/follows', {
        profile,
        title: 'Following',
        people: follows.map(follow => follow.following).filter(Boolean),
        total,
        emptyMessage: `${profile.name} isn't following anyone yet.`
    });
}));

// Usernames are stored in lower case, so profile links work with any
// capitalization.
async function findUser(username, select) {
    const query = User.findOne({ username: String(username).toLowerCase() });
    const user = await (select ? query.select(select) : query);

    if (!user) {
        throw httpError(404, 'No one has that username.');
    }

    return user;
}


module.exports = router;
