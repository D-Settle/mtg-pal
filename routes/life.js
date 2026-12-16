const express = require('express');
const QRCode = require('qrcode');
const User = require('../models/user');
const Follow = require('../models/follow');
const liveGames = require('../services/liveGames');
const { isLoggedIn } = require('../middleware');
const { catchAsync, httpError } = require('../utils');

// Mounted at /life. The Commander life tracker runs in the browser (and
// saves the game there), so it works for everyone, signed in or not.
// A signed-in player can share a game live (/life/:code): everyone with the
// link sees it update in real time (services/liveSocket.js).
const router = express.Router();

// Most players suggested at once.
const SUGGESTION_LIMIT = 8;

const PLAYER_FIELDS = 'username displayName avatarUpdatedAt';

router.get('/', (req, res) => {
    res.render('life/tracker', { live: null });
});

// "Sign in to share" comes here: signing in returns to this address, which
// goes back to the tracker (the game is still saved in the browser).
router.get('/sign-in', isLoggedIn, (req, res) => {
    res.redirect('/life');
});

// Players to seat by username, as JSON: [{ username, name, avatarUrl }].
// With ?q=, users whose username starts with it. Without, the signed-in
// user and the people they follow (empty when signed out).
router.get('/players', catchAsync(async (req, res) => {
    const query = String(req.query.q || '').trim().toLowerCase().replace(/^@/, '');

    let users;

    if (query) {
        // Usernames are letters, numbers, - and _; anything else matches no one.
        if (!/^[a-z0-9_-]{1,30}$/.test(query)) {
            return res.json([]);
        }

        users = await User.find({ username: { $regex: `^${query}` } }, PLAYER_FIELDS)
            .sort({ username: 1 })
            .limit(SUGGESTION_LIMIT);
    } else if (req.user) {
        const follows = await Follow.find({ follower: req.user._id })
            .sort({ createdAt: -1 })
            .limit(SUGGESTION_LIMIT - 1)
            .populate('following', PLAYER_FIELDS);

        users = [req.user, ...follows.map(follow => follow.following).filter(Boolean)];
    } else {
        users = [];
    }

    res.json(users.map(user => ({
        username: user.username,
        name: user.name,
        avatarUrl: user.avatarUrl
    })));
}));

// Shares the browser's game live. Sent as JSON: { players: [{ name,
// username, life, counters, commanderDamage }] }. Responds with { code }.
router.post('/games', isLoggedIn, express.json({ limit: '20kb' }), catchAsync(async (req, res) => {
    try {
        const game = await liveGames.createGame(req.user, req.body?.players);
        res.json({ code: game.code });
    } catch (error) {
        if (error instanceof liveGames.GameError) {
            throw httpError(400, error.message);
        }

        throw error;
    }
}));

// A live game. Anyone with the code can watch.
router.get('/:code', catchAsync(async (req, res) => {
    const game = await findLiveGame(req);

    res.render('life/tracker', {
        live: {
            code: game.code,
            state: liveGames.publicState(game),
            you: req.user ? { id: String(req.user._id), username: req.user.username } : null,
            url: liveUrl(req, game.code)
        }
    });
}));

// "Sign in to play" on a live game: signing in comes back to the game.
router.get('/:code/sign-in', isLoggedIn, (req, res) => {
    const code = liveGames.normalizeCode(req.params.code);
    res.redirect(code ? `/life/${code}` : '/life');
});

// A QR code for joining a live game from another phone.
router.get('/:code/qr.svg', catchAsync(async (req, res) => {
    const game = await findLiveGame(req);
    const svg = await QRCode.toString(liveUrl(req, game.code), { type: 'svg', margin: 1 });

    res.type('image/svg+xml').set('Cache-Control', 'public, max-age=86400').send(svg);
}));

async function findLiveGame(req) {
    const game = await liveGames.findGame(req.params.code);

    if (!game) {
        throw httpError(404, "That live game doesn't exist or has expired.");
    }

    return game;
}

// The game's full address, e.g. https://mtg-pal.onrender.com/life/K7Q4M.
const liveUrl = (req, code) => `${req.protocol}://${req.get('host')}/life/${code}`;

module.exports = router;
