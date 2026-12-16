// Live (shared) life tracker games: creating them and changing them.
// The browser sends actions over Socket.IO (services/liveSocket.js); the
// rules here decide whether they're allowed and save the result.

const crypto = require('crypto');
const mongoose = require('mongoose');
const LiveGame = require('../models/liveGame');
const { COUNTER_TYPES } = LiveGame;
const User = require('../models/user');

const STARTING_LIFE = 40;
const MIN_PLAYERS = 2;
const MAX_PLAYERS = 8;
const LIFE_LIMIT = 9999;
const MAX_STEP = 100;
const POISON_LIMIT = 10;
const COMMANDER_LIMIT = 21;
const COUNTER_LIMIT = 999;

// Quick taps on the same player by the same person count as one change.
const GROUP_MS = 1500;

// Letters and digits that can't be mistaken for each other (no 0/O, 1/I/L).
const CODE_LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 5;
const CODE_PATTERN = new RegExp(`^[${CODE_LETTERS}]{${CODE_LENGTH}}$`);

// A problem to show the player (not a server error).
class GameError extends Error {}

const counterOf = (player, type) => player.counters?.[type] || 0;
const damageFrom = (player, source) => player.commanderDamage?.[source] || 0;

// Out at 0 life, 10 poison counters, or 21 damage from one commander.
const isOut = player =>
    player.life <= 0 ||
    counterOf(player, 'poison') >= POISON_LIMIT ||
    (player.commanderDamage || []).some(damage => damage >= COMMANDER_LIMIT);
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

const isCount = value => Number.isInteger(value) && value >= 0 && value <= COUNTER_LIMIT;

// A shared game's counters: { poison: 3, ... } and commander damage by seat.
function readCounters(player, playerCount) {
    const counters = {};

    COUNTER_TYPES.forEach(type => {
        const value = Number(player?.counters?.[type] ?? 0);

        if (!isCount(value)) {
            throw new GameError('Counters must be whole numbers.');
        }

        counters[type] = value;
    });

    const damage = player?.commanderDamage ?? [];

    if (!Array.isArray(damage) || damage.length > playerCount || !damage.every(value => isCount(Number(value)))) {
        throw new GameError('Commander damage must be whole numbers.');
    }

    return { counters, commanderDamage: damage.map(Number) };
}

// Shares a game from the tracker: players as { name, username, life,
// counters, commanderDamage }. Usernames are checked; a seat with an unknown (or repeated) username is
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

        const extras = readCounters(player, submitted.length);
        const username = String(player?.username || '').toLowerCase();
        const user = users.find(found => found.username === username && !seated.has(username));

        if (user) {
            seated.add(username);
            return {
                name: user.name,
                user: user._id,
                username: user.username,
                avatarUrl: user.avatarUrl,
                life,
                ...extras
            };
        }

        const name = String(player?.name || '').trim().slice(0, 30) || `Player ${index + 1}`;
        return { name, life, ...extras };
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
// action: { type: 'change', player, delta, kind, source } | { type: 'undo' } |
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
        const kind = action.kind ?? 'life';
        const player = game.players[index];
        const source = kind === 'commander' ? Number(action.source) : null;

        if (!player || !Number.isInteger(delta) || delta === 0 || Math.abs(delta) > MAX_STEP ||
            !(kind === 'life' || kind === 'commander' || COUNTER_TYPES.includes(kind)) ||
            (kind === 'commander' && (!Number.isInteger(source) || source === index || !game.players[source]))) {
            throw new GameError('That change was not understood.');
        }

        if (!controls(game, user, index)) {
            throw new GameError(`Only ${player.name} or the host can change that.`);
        }

        if (isOver(game)) {
            throw new GameError('The game is over.');
        }

        if (isOut(player)) {
            throw new GameError(`${player.name} is out.`);
        }

        const applied = changeBy(game, index, kind, source, delta);

        // Already at 0 (counters don't go below 0): nothing to save.
        if (applied === 0) {
            return;
        }

        const now = new Date();
        const last = game.history[game.history.length - 1];
        const same = last && last.player === index && (last.kind || 'life') === kind &&
            (last.source ?? null) === source && last.by.equals(user._id) && now - last.at < GROUP_MS;

        if (same) {
            last.delta += applied;
            last.at = now;

            if (last.delta === 0) {
                game.history.pop();
            }
        } else {
            game.history.push({ player: index, kind, source, delta: applied, by: user._id, at: now });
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

        changeBy(game, last.player, last.kind || 'life', last.source ?? null, -last.delta);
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
                player.counters = {};
                player.commanderDamage = [];
            });
            game.history = [];
        } else {
            game.status = 'ended';
        }

        return;
    }

    throw new GameError('That action was not understood.');
}

// Changes a player's life, a counter, or commander damage taken from the
// commander in seat source (which also takes away that much life).
// Counters stop at 0. Returns how much it actually changed.
function changeBy(game, index, kind, source, delta) {
    const player = game.players[index];

    if (kind === 'life') {
        if (Math.abs(player.life + delta) > LIFE_LIMIT) {
            throw new GameError('That life total is too large.');
        }

        player.life += delta;
        return delta;
    }

    const before = kind === 'commander' ? damageFrom(player, source) : counterOf(player, kind);
    const after = Math.min(Math.max(before + delta, 0), COUNTER_LIMIT);
    const applied = after - before;

    if (kind === 'commander') {
        if (Math.abs(player.life - applied) > LIFE_LIMIT) {
            throw new GameError('That life total is too large.');
        }

        const damage = game.players.map((_, seat) => damageFrom(player, seat));
        damage[source] = after;
        player.commanderDamage = damage;
        player.life -= applied;
    } else {
        player.counters = { ...(player.counters?.toObject?.() ?? player.counters), [kind]: after };
    }

    return applied;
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
            counters: Object.fromEntries(COUNTER_TYPES.map(type => [type, counterOf(player, type)])),
            commanderDamage: game.players.map((_, seat) => damageFrom(player, seat)),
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
