// Real-time updates for shared life tracker games, using Socket.IO.
//
// Each game is a "room": a browser joins the room for the game it's
// showing, and every change is sent only to the browsers in that room, so
// any number of games can run at once. The signed-in user comes from the
// same login session as the rest of the site.
//
// One server keeps all rooms in memory. Running more than one server would
// need a shared adapter (e.g. @socket.io/redis-adapter) so rooms span them.

const { Server } = require('socket.io');
const liveGames = require('./liveGames');

// Each browser may send this many actions per window (tapping fast is fine;
// a script flooding the server isn't).
const ACTION_LIMIT = 40;
const ACTION_WINDOW_MS = 5000;

const roomFor = code => `game:${code}`;

function attachLiveGames(httpServer, { sessionMiddleware, passport }) {
    const io = new Server(httpServer);

    // Read the login session when the connection starts (not on every
    // message), so socket.request.user is the signed-in user, if any.
    const onlyForHandshake = middleware => (req, res, next) => {
        const isHandshake = req._query.sid === undefined;
        return isHandshake ? middleware(req, res, next) : next();
    };

    io.engine.use(onlyForHandshake(sessionMiddleware));
    io.engine.use(onlyForHandshake(passport.session()));

    // Tells everyone in a game how many browsers are watching it.
    const sendPresence = async code => {
        const sockets = await io.in(roomFor(code)).fetchSockets();
        io.to(roomFor(code)).emit('presence', { connected: sockets.length });
    };

    io.on('connection', socket => {
        const user = socket.request.user || null;
        let actionTimes = [];

        // join(code) → { state, you } or { error }
        socket.on('join', async (code, reply = () => {}) => {
            try {
                const game = await liveGames.findGame(code);

                if (!game) {
                    return reply({ error: 'missing' });
                }

                if (socket.data.code && socket.data.code !== game.code) {
                    socket.leave(roomFor(socket.data.code));
                }

                socket.data.code = game.code;
                await socket.join(roomFor(game.code));

                reply({
                    state: liveGames.publicState(game),
                    you: user ? { id: String(user._id), username: user.username } : null
                });

                sendPresence(game.code);
            } catch (error) {
                console.error(error);
                reply({ error: 'Something went wrong.' });
            }
        });

        // action({ type, player, delta }) → { ok } or { error, state }
        socket.on('action', async (action, reply = () => {}) => {
            const code = socket.data.code;

            if (!code) {
                return reply({ error: 'Join the game first.' });
            }

            const now = Date.now();
            actionTimes = actionTimes.filter(time => now - time < ACTION_WINDOW_MS);

            if (actionTimes.length >= ACTION_LIMIT) {
                return reply({ error: 'Slow down a little.' });
            }

            actionTimes.push(now);

            try {
                const game = await liveGames.applyAction(code, user, action);
                io.to(roomFor(code)).emit('state', liveGames.publicState(game));
                reply({ ok: true });
            } catch (error) {
                if (!(error instanceof liveGames.GameError)) {
                    console.error(error);
                }

                // Send the real game back so the browser can undo its guess.
                const game = await liveGames.findGame(code).catch(() => null);

                reply({
                    error: error instanceof liveGames.GameError ? error.message : 'Something went wrong.',
                    state: game ? liveGames.publicState(game) : null
                });
            }
        });

        socket.on('disconnect', () => {
            if (socket.data.code) {
                sendPresence(socket.data.code);
            }
        });
    });

    return io;
}

module.exports = { attachLiveGames };
