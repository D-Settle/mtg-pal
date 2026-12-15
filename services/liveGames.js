// Live (shared) life tracker games: creating them and changing them.
// The browser sends actions over Socket.IO (services/liveSocket.js); the
// rules here decide whether they're allowed and save the result.

const crypto = require('crypto');
const mongoose = require('mongoose');
const LiveGame = require('../models/liveGame');
const User = require('../models/user');

const STARTING_LIFE = 40;
const MIN_PLAYERS = 2;
const MAX_PLAYERS = 8;
const LIFE_LIMIT = 9999;
const MAX_STEP = 100;

// Quick taps on the same player by the same person count as one change.
const GROUP_MS = 1500;

// Letters and digits that can't be mistaken for each other (no 0/O, 1/I/L).
const CODE_LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 5;
const CODE_PATTERN = new RegExp(`^[${CODE_LETTERS}]{${CODE_LENGTH}}$`);

// A problem to show the player (not a server error).
class GameError extends Error {}

const isOut = player => player.life <= 0;
const isOver = game => game.players.filter(player => !isOut(player)).length <= 1;

function newCode() {
    return Array.from(
        { length: CODE_LENGTH },
        () => CODE_LETTERS[crypto.randomInt(CODE_LETTERS.length)]
    ).join('');
}

function normalizeCode(code) {
    const value = String(code || '').trim().toUpperCase();
    return CODE_PATTERN.test(value) ? value : null;
}

function findGame(code) {
    const value = normalizeCode(code);
    return value ? LiveGame.findOne({ code: value }) : null;
}

// Shares a game from the tracker: players as { name, username, life }.
// Usernames are checked; a seat with an unknown (or repeated) username is
// kept as a plain name.
async function createGame(host, submitted) {
    if (!Array.isArray(submitted) || submitted.length < MIN_PLAYERS || submitted.length > MAX_PLAYERS) {
        throw new GameError(`A game needs ${MIN_PLAYERS} to ${MAX_PLAYERS} players.`);
    }

    const usernames = submitted
        .map(player => String(player?.username || '').toLowerCase())
        .filter(Boolean);
    const users = await User.find(
        { username: { $in: usernames } },
        'username displayName avatarUpdatedAt'
    );
    const seated = new Set();

    const players = submitted.map((player, index) => {
        const life = Number(player?.life ?? STARTING_LIFE);

        if (!Number.isInteger(life) || Math.abs(life) > LIFE_LIMIT) {
            throw new GameError('Life totals must be whole numbers.');
        }

        const username = String(player?.username || '').toLowerCase();
        const user = users.find(found => found.username === username && !seated.has(username));

        if (user) {
            seated.add(username);
            return {
                name: user.name,
                user: user._id,
                username: user.username,
                avatarUrl: user.avatarUrl,
                life
            };
        }

        const name = String(player?.name || '').trim().slice(0, 30) || `Player ${index + 1}`;
        return { name, life };
    });

    for (let attempt = 0; attempt < 5; attempt++) {
        const game = new LiveGame({
            code: newCode(),
            host: host._id,
            hostUsername: host.username,
            players
        });
        game.keepAlive();

        try {
            return await game.save();
        } catch (error) {
            // The code was taken: try another.
            if (error.code !== 11000) {
                throw error;
            }
        }
    }

    throw new Error('Could not make a game code.');
}

const isHost = (game, user) => Boolean(user && game.host.equals(user._id));

const controls = (game, user, index) =>
    isHost(game, user) || Boolean(user && game.players[index]?.user?.equals(user._id));

// Actions on one game, waiting their turn: each game's changes are saved
// one at a time on this server, so a burst of taps never collides with
// itself. (With more than one server, the version check below still
// keeps two servers from overwriting each other.)
const queues = new Map();

function oneAtATime(code, task) {
    const previous = queues.get(code) || Promise.resolve();
    const run = previous.catch(() => {}).then(task);

    queues.set(code, run);
    run.catch(() => {}).finally(() => {
        if (queues.get(code) === run) {
            queues.delete(code);
        }
    });

    return run;
}

// Applies one action from a player and saves it. If someone else changed
// the game at the same moment, it starts again from their version.
// action: { type: 'change', player, delta } | { type: 'undo' } |
//         { type: 'rematch' } | { type: 'end' } |
//         seats: { type: 'claim' | 'cancelClaim' | 'approveClaim' |
//                  'declineClaim' | 'release', player }
function applyAction(code, user, action) {
    if (!user) {
        return Promise.reject(new GameError('Sign in to change life totals.'));
    }

    return oneAtATime(normalizeCode(code), () => saveAction(code, user, action));
}

async function saveAction(code, user, action) {
    for (let attempt = 0; attempt < 8; attempt++) {
        const game = await findGame(code);

        if (!game) {
            throw new GameError('This game no longer exists.');
        }

        if (game.status === 'ended') {
            throw new GameError('This game has ended.');
        }

        applyTo(game, user, action);
        game.keepAlive();

        try {
            return await game.save();
        } catch (error) {
            if (!(error instanceof mongoose.Error.VersionError)) {
                throw error;
            }
        }
    }

    throw new GameError('The game is busy. Try again.');
}

function applyTo(game, user, action) {
    const type = action?.type;

    if (type === 'change') {
        const index = Number(action.player);
        const delta = Number(action.delta);
        const player = game.players[index];

        if (!player || !Number.isInteger(delta) || delta === 0 || Math.abs(delta) > MAX_STEP) {
            throw new GameError('That change was not understood.');
        }

        if (!controls(game, user, index)) {
            throw new GameError(`Only ${player.name} or the host can change that life total.`);
        }

        if (isOver(game)) {
            throw new GameError('The game is over.');
        }

        if (isOut(player)) {
            throw new GameError(`${player.name} is out.`);
        }

        if (Math.abs(player.life + delta) > LIFE_LIMIT) {
            throw new GameError('That life total is too large.');
        }

        player.life += delta;

        const now = new Date();
        const last = game.history[game.history.length - 1];

        if (last && last.player === index && last.by.equals(user._id) && now - last.at < GROUP_MS) {
            last.delta += delta;
            last.at = now;

            if (last.delta === 0) {
                game.history.pop();
            }
        } else {
            game.history.push({ player: index, delta, by: user._id, at: now });
        }

        return;
    }

    if (type === 'undo') {
        const last = game.history[game.history.length - 1];

        if (!last) {
            throw new GameError('Nothing to undo.');
        }

        if (!isHost(game, user) && !last.by.equals(user._id)) {
            throw new GameError('Only the host can undo someone else\'s change.');
        }

        game.players[last.player].life -= last.delta;
        game.history.pop();
        return;
    }

    if (SEAT_ACTIONS[type]) {
        const index = Number(action.player);

        if (!game.players[index]) {
            throw new GameError('That seat was not understood.');
        }

        SEAT_ACTIONS[type](game, user, index);
        return;
    }

    if (type === 'rematch' || type === 'end') {
        if (!isHost(game, user)) {
            throw new GameError('Only the host can do that.');
        }

        if (type === 'rematch') {
            game.players.forEach(player => {
                player.life = STARTING_LIFE;
            });
            game.history = [];
        } else {
            game.status = 'ended';
        }

        return;
    }

    throw new GameError('That action was not understood.');
}

// CLAIMING SEATS
// A seat typed as a plain name can be taken over by the person playing it:
// they ask ("This is me"), the host approves, and from then on they can
// change their own life. The host can also undo it (release the seat).

const seatOf = (game, userId) => game.players.findIndex(player => player.user?.equals(userId));

function linkSeat(player, { user, username, name, avatarUrl }) {
    player.user = user;
    player.username = username;
    player.name = name;
    player.avatarUrl = avatarUrl;
    player.claim = null;
}

const SEAT_ACTIONS = {
    // "This is me": asks for the seat (the host just takes it).
    claim(game, user, index) {
        const player = game.players[index];

        if (player.user) {
            throw new GameError(`${player.name} is already linked to an account.`);
        }

        if (seatOf(game, user._id) >= 0) {
            throw new GameError('You already have a seat in this game.');
        }

        if (player.claim && !player.claim.user.equals(user._id)) {
            throw new GameError(`Someone has already asked for ${player.name}'s seat.`);
        }

        const request = {
            user: user._id,
            username: user.username,
            name: user.name,
            avatarUrl: user.avatarUrl
        };

        if (isHost(game, user)) {
            linkSeat(player, request);
            return;
        }

        // One request at a time: asking for this seat drops any other.
        game.players.forEach(other => {
            if (other.claim?.user.equals(user._id)) {
                other.claim = null;
            }
        });

        player.claim = request;
    },

    cancelClaim(game, user, index) {
        const player = game.players[index];

        if (player.claim?.user.equals(user._id)) {
            player.claim = null;
        }
    },

    approveClaim(game, user, index) {
        const player = game.players[index];

        if (!isHost(game, user)) {
            throw new GameError('Only the host can approve seats.');
        }

        if (!player.claim) {
            throw new GameError('No one is asking for that seat.');
        }

        const request = player.claim;

        if (seatOf(game, request.user) >= 0) {
            player.claim = null;
            throw new GameError(`${request.name} already has a seat.`);
        }

        linkSeat(player, request);

        // Their other requests (if any) are no longer needed.
        game.players.forEach(other => {
            if (other.claim?.user.equals(request.user)) {
                other.claim = null;
            }
        });
    },

    declineClaim(game, user, index) {
        if (!isHost(game, user)) {
            throw new GameError('Only the host can decline seats.');
        }

        game.players[index].claim = null;
    },

    // Unlinks a seat from its account, keeping the name.
    release(game, user, index) {
        if (!isHost(game, user)) {
            throw new GameError('Only the host can unlink seats.');
        }

        const player = game.players[index];
        player.user = null;
        player.username = null;
        player.avatarUrl = null;
    }
};

// What everyone watching sees (sent to every browser in the game).
function publicState(game) {
    const last = game.history[game.history.length - 1];

    return {
        code: game.code,
        status: game.status,
        hostId: String(game.host),
        hostUsername: game.hostUsername,
        players: game.players.map(player => ({
            name: player.name,
            userId: player.user ? String(player.user) : null,
            username: player.username,
            avatarUrl: player.avatarUrl,
            life: player.life,
            claim: player.claim
                ? {
                    userId: String(player.claim.user),
                    username: player.claim.username,
                    name: player.claim.name,
                    avatarUrl: player.claim.avatarUrl
                }
                : null
        })),
        canUndo: Boolean(last),
        lastChangeBy: last ? String(last.by) : null
    };
}

module.exports = {
    GameError,
    STARTING_LIFE,
    normalizeCode,
    findGame,
    createGame,
    applyAction,
    publicState
};
