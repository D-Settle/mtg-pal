// Commander life tracker (views/life/tracker.ejs).
//
// Each player starts at 40 life; it can go higher. A player at 0 or below
// is out, and the game is over when one player (or no one) is left. Undo
// reverses the last change, which also brings back a player knocked out by
// mistake. Quick taps on the same player count as one change, shown as a
// running "-3" next to the total.
//
// Two modes:
// - On this device (/life): setup asks how many players and who they are
//   (a typed name, or an MTG Pal user picked by username; suggestions come
//   from /life/players). The game is saved in this browser (localStorage),
//   so a refresh or a locked phone doesn't lose it. A signed-in user can
//   Share Live, which moves the game to the server.
// - Live (/life/:code): the server keeps the game and sends every change
//   to everyone watching (Socket.IO, services/liveSocket.js). The host can
//   change anything; a player signed in as their seat's user can change
//   their own life; everyone else watches. Changes show right away and are
//   corrected if the server says no.

(() => {
    const STARTING_LIFE = 40;
    const MIN_PLAYERS = 2;
    const MAX_PLAYERS = 8;
    const DEFAULT_PLAYERS = 4;
    const STORAGE_KEY = 'mtgpal.lifeTracker.v1';
    const GROUP_MS = 1500;

    const byId = id => document.getElementById(id);
    const readJson = id => (byId(id) ? JSON.parse(byId(id).textContent) : null);

    const currentUser = readJson('lifeCurrentUser');
    const liveData = readJson('lifeLive');

    const gameSection = byId('lifeGame');
    const board = byId('lifeBoard');
    const playerTemplate = byId('lifePlayerTemplate');
    const undoButton = byId('lifeUndo');
    const statusText = byId('lifeStatus');
    const result = byId('lifeResult');
    const resultText = byId('lifeResultText');

    // What's saved in this browser:
    // { seats: [{ name, user }], game: { players, history } | null, liveCode }
    // A local player: { name, user: { username, name, avatarUrl } | null, life }.
    let saved = load();


    // SAVING (this browser)

    function load() {
        try {
            const data = JSON.parse(localStorage.getItem(STORAGE_KEY));

            if (data && Array.isArray(data.seats)) {
                return data;
            }
        } catch {
            // Missing or unreadable: start fresh.
        }

        return {
            seats: Array.from({ length: DEFAULT_PLAYERS }, (_, index) => ({
                name: '',
                user: index === 0 ? currentUser : null
            })),
            game: null,
            liveCode: null
        };
    }

    function save() {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
        } catch {
            // Private browsing or full storage: the game still works, unsaved.
        }
    }


    // SHARED: player panels

    // A profile picture or first initial, like views/users/avatar.ejs.
    function avatar(user, size) {
        if (user.avatarUrl) {
            const image = document.createElement('img');
            image.src = user.avatarUrl;
            image.alt = '';
            image.className = `avatar avatar-${size}`;
            return image;
        }

        const initial = document.createElement('span');
        initial.className = `avatar avatar-${size} avatar-initial`;
        initial.setAttribute('aria-hidden', 'true');
        initial.textContent = user.name.charAt(0).toUpperCase();
        return initial;
    }

    const isOut = player => player.life <= 0;
    const isGameOver = players => players.filter(player => !isOut(player)).length <= 1;

    // Each player's life at the last redraw, to show how much it changed.
    let shownLives = [];
    const changes = new Map(); // player index → { delta, timer }

    // players: [{ name, picture: { name, avatarUrl } | null, life }]
    function buildBoard(players, onTap) {
        board.dataset.count = players.length;
        shownLives = players.map(player => player.life);
        changes.forEach(change => clearTimeout(change.timer));
        changes.clear();

        board.replaceChildren(...players.map((player, index) => {
            const panel = playerTemplate.content.firstElementChild.cloneNode(true);
            panel.dataset.color = index;
            paintName(panel, player);

            panel.querySelectorAll('[data-delta]').forEach(button => {
                button.addEventListener('click', () => onTap(index, Number(button.dataset.delta)));
            });

            return panel;
        }));
    }

    // The name (and picture) on a panel, and the buttons' spoken labels.
    // Redrawn only when they change (a live seat can change hands).
    function paintName(panel, player) {
        const name = panel.querySelector('.life-name');
        const signature = `${player.name}|${player.picture ? player.picture.avatarUrl || 'initial' : ''}`;

        if (name.dataset.signature === signature) {
            return;
        }

        name.dataset.signature = signature;
        name.replaceChildren();

        if (player.picture) {
            name.append(avatar(player.picture, 'sm'));
        }
        name.append(document.createTextNode(player.name));

        panel.querySelectorAll('[data-delta]').forEach(button => {
            const delta = Number(button.dataset.delta);
            button.setAttribute(
                'aria-label',
                `${player.name}: ${delta < 0 ? 'lose' : 'gain'} ${Math.abs(delta)} life`
            );
        });
    }

    function noteChange(index, delta) {
        const change = changes.get(index) || { delta: 0 };
        clearTimeout(change.timer);
        change.delta += delta;
        change.timer = setTimeout(() => {
            changes.delete(index);
            paintChange(index);
        }, GROUP_MS);
        changes.set(index, change);
    }

    function paintChange(index) {
        const label = board.querySelectorAll('.life-change')[index];
        const delta = changes.get(index)?.delta || 0;

        if (label) {
            label.textContent = delta === 0 ? '' : (delta > 0 ? `+${delta}` : `${delta}`);
            label.classList.toggle('is-gain', delta > 0);
        }
    }

    // Redraws totals and which buttons work. canControl(index) says whether
    // this person may change that player; status is the toolbar text;
    // decorate(panel, index) adds anything else (live seat claims).
    function renderBoard(players, { canControl = () => true, status = '', decorate } = {}) {
        const panels = board.querySelectorAll('.life-player');
        const gameOver = isGameOver(players);

        players.forEach((player, index) => {
            const panel = panels[index];
            const out = isOut(player);
            const allowed = canControl(index);

            if (shownLives[index] !== undefined && player.life !== shownLives[index]) {
                noteChange(index, player.life - shownLives[index]);
            }
            shownLives[index] = player.life;

            paintName(panel, player);
            decorate?.(panel, index);

            panel.classList.toggle('is-out', out);
            panel.classList.toggle('is-readonly', !allowed);
            panel.querySelector('.life-value').textContent = player.life;
            panel.querySelectorAll('button[data-delta]').forEach(button => {
                button.disabled = out || gameOver || !allowed;
            });
            paintChange(index);
        });

        const left = players.filter(player => !isOut(player));
        statusText.textContent = status || `${left.length} of ${players.length} players left`;

        result.classList.toggle('d-none', !gameOver);
        if (gameOver) {
            resultText.textContent = left.length === 1
                ? `${left[0].name} wins!`
                : 'Game over: no players left.';
        }
    }


    if (liveData) {
        startLive(liveData);
    } else {
        startLocal();
    }


    // ON THIS DEVICE

    function startLocal() {
        const setupSection = byId('lifeSetup');
        const setupForm = byId('lifeSetupForm');
        const seatsList = byId('lifeSeats');

        const playerName = (seat, index) =>
            seat.user?.name || seat.name.trim() || `Player ${index + 1}`;

        const localPlayers = () => saved.game.players.map(player => ({
            name: player.name,
            picture: player.user,
            life: player.life
        }));

        function showSetup() {
            gameSection.classList.add('d-none');
            setupSection.classList.remove('d-none');

            const count = Math.min(Math.max(saved.seats.length, MIN_PLAYERS), MAX_PLAYERS);
            setupForm.elements.playerCount.value = String(count);

            // Signed in and not seated yet: take the first seat if it's empty.
            const first = saved.seats[0];
            const seated = saved.seats.some(seat => seat.user?.username === currentUser?.username);

            if (currentUser && !seated && first && !first.user && !first.name.trim()) {
                first.user = currentUser;
                save();
            }

            // A live game this browser shared may still be going.
            const rejoin = byId('lifeRejoin');
            rejoin.classList.toggle('d-none', !saved.liveCode);
            if (saved.liveCode) {
                byId('lifeRejoinCode').textContent = saved.liveCode;
                byId('lifeRejoinLink').href = `/life/${saved.liveCode}`;
            }

            renderSeats();
        }

        function setPlayerCount(count) {
            const seats = saved.seats.slice(0, count);

            while (seats.length < count) {
                seats.push({ name: '', user: null });
            }

            saved.seats = seats;
            save();
            renderSeats();
        }

        function renderSeats() {
            seatsList.replaceChildren(...saved.seats.map(renderSeat));
        }

        // One seat: a chip for a chosen user, or a text box with suggestions.
        function renderSeat(seat, index) {
            const column = document.createElement('div');
            column.className = 'col-12 col-sm-6';

            const box = document.createElement('div');
            box.className = 'life-seat';
            box.dataset.color = index;
            column.append(box);

            if (seat.user) {
                const chip = document.createElement('div');
                chip.className = 'life-seat-chip';

                const label = document.createElement('span');
                label.className = 'life-seat-chip-name';
                label.textContent = seat.user.name;

                const handle = document.createElement('span');
                handle.className = 'small text-body-secondary';
                handle.textContent = `@${seat.user.username}`;

                const remove = document.createElement('button');
                remove.type = 'button';
                remove.className = 'btn-close ms-auto';
                remove.setAttribute('aria-label', `Remove ${seat.user.name} from seat ${index + 1}`);
                remove.addEventListener('click', () => {
                    seat.user = null;
                    seat.name = '';
                    save();
                    renderSeats();
                    seatsList.querySelectorAll('.life-seat input')[index]?.focus();
                });

                chip.append(avatar(seat.user, 'sm'), label, handle, remove);
                box.append(chip);
                return column;
            }

            const input = document.createElement('input');
            input.type = 'text';
            input.className = 'form-control';
            input.maxLength = 30;
            input.autocomplete = 'off';
            input.placeholder = `Player ${index + 1}`;
            input.value = seat.name;
            input.setAttribute('aria-label', `Player ${index + 1}: name or username`);

            const suggestions = document.createElement('div');
            suggestions.className = 'life-suggestions list-group shadow d-none';
            suggestions.setAttribute('role', 'listbox');

            box.append(input, suggestions);
            setUpSuggestions(seat, input, suggestions);
            return column;
        }

        // Suggests MTG Pal users as you type (or, in an empty box, you and
        // the people you follow). Picking one seats them; otherwise the
        // typed text is the player's name.
        function setUpSuggestions(seat, input, list) {
            let requestNumber = 0;
            let timer = null;
            let users = [];
            let highlighted = -1;

            const hide = () => {
                list.classList.add('d-none');
                highlighted = -1;
            };

            const pick = user => {
                seat.user = user;
                seat.name = '';
                save();
                renderSeats();
            };

            const show = () => {
                list.replaceChildren(...users.map((user, index) => {
                    const option = document.createElement('button');
                    option.type = 'button';
                    option.className = 'list-group-item list-group-item-action d-flex align-items-center gap-2';
                    option.classList.toggle('active', index === highlighted);
                    option.setAttribute('role', 'option');

                    const label = document.createElement('span');
                    label.textContent = user.name;

                    const handle = document.createElement('span');
                    handle.className = 'small text-body-secondary ms-auto';
                    handle.textContent = `@${user.username}`;

                    option.append(avatar(user, 'sm'), label, handle);

                    // mousedown, so it runs before the text box loses focus.
                    option.addEventListener('mousedown', event => {
                        event.preventDefault();
                        pick(user);
                    });

                    return option;
                }));

                list.classList.toggle('d-none', users.length === 0);
            };

            const search = async () => {
                const thisRequest = ++requestNumber;
                const query = input.value.trim();

                try {
                    const response = await fetch(`/life/players?q=${encodeURIComponent(query)}`, {
                        headers: { Accept: 'application/json' }
                    });
                    const found = response.ok ? await response.json() : [];

                    if (thisRequest !== requestNumber || document.activeElement !== input) {
                        return;
                    }

                    // Someone already seated can't sit twice.
                    const seated = new Set(
                        saved.seats.filter(other => other.user).map(other => other.user.username)
                    );
                    users = found.filter(user => !seated.has(user.username));
                    highlighted = -1;
                    show();
                } catch {
                    hide();
                }
            };

            input.addEventListener('input', () => {
                seat.name = input.value;
                save();
                clearTimeout(timer);
                timer = setTimeout(search, 200);
            });

            input.addEventListener('focus', search);
            input.addEventListener('blur', () => setTimeout(hide, 100));

            input.addEventListener('keydown', event => {
                const open = !list.classList.contains('d-none');

                if (open && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
                    event.preventDefault();
                    const step = event.key === 'ArrowDown' ? 1 : -1;
                    highlighted = (highlighted + step + users.length) % users.length;
                    show();
                } else if (open && event.key === 'Enter' && highlighted >= 0) {
                    event.preventDefault();
                    pick(users[highlighted]);
                } else if (event.key === 'Escape') {
                    hide();
                }
            });
        }

        setupForm.addEventListener('change', event => {
            if (event.target.name === 'playerCount') {
                setPlayerCount(Number(event.target.value));
            }
        });

        setupForm.addEventListener('submit', event => {
            event.preventDefault();

            saved.game = {
                players: saved.seats.map((seat, index) => ({
                    name: playerName(seat, index),
                    user: seat.user,
                    life: STARTING_LIFE
                })),
                history: []
            };

            save();
            showGame();
        });

        function showGame() {
            setupSection.classList.add('d-none');
            gameSection.classList.remove('d-none');
            buildBoard(localPlayers(), changeLife);
            render();
        }

        function render() {
            renderBoard(localPlayers());
            undoButton.disabled = saved.game.history.length === 0;
        }

        function changeLife(index, delta) {
            const { players, history } = saved.game;
            const player = players[index];

            if (isOut(player) || isGameOver(players)) {
                return;
            }

            player.life += delta;

            // Group quick taps on the same player into one change.
            const now = Date.now();
            const last = history[history.length - 1];

            if (last && last.player === index && now - last.at < GROUP_MS) {
                last.delta += delta;
                last.at = now;

                if (last.delta === 0) {
                    history.pop();
                }
            } else {
                history.push({ player: index, delta, at: now });
            }

            save();
            render();
        }

        function undo() {
            const entry = saved.game.history.pop();

            if (!entry) {
                return;
            }

            saved.game.players[entry.player].life -= entry.delta;
            save();
            render();
        }

        function newGame() {
            if (!isGameOver(saved.game.players) && !confirm('End this game and start a new one?')) {
                return;
            }

            saved.game = null;
            save();
            showSetup();
        }

        // Moves this game to the server and opens its live page.
        async function shareLive() {
            const button = byId('lifeShareLive');
            button.disabled = true;
            button.textContent = 'Sharing…';

            try {
                const response = await fetch('/life/games', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
                    body: JSON.stringify({
                        players: saved.game.players.map(player => ({
                            name: player.name,
                            username: player.user?.username || null,
                            life: player.life
                        }))
                    })
                });

                if (!response.ok) {
                    throw new Error(await response.text() || 'The game could not be shared.');
                }

                const { code } = await response.json();
                saved.game = null;
                saved.liveCode = code;
                save();
                window.location.href = `/life/${code}`;
            } catch (error) {
                showFlash(error.message || 'The game could not be shared.');
                button.disabled = false;
                button.textContent = 'Share Live';
            }
        }

        undoButton.addEventListener('click', undo);
        byId('lifeNewGame').addEventListener('click', newGame);
        byId('lifeResultNewGame').addEventListener('click', newGame);
        byId('lifeShareLive')?.addEventListener('click', shareLive);

        // Carry on a saved game, or set one up.
        if (saved.game) {
            showGame();
        } else {
            showSetup();
        }
    }


    // LIVE

    function startLive({ code, state: firstState, you: firstYou }) {
        const notice = byId('lifeLiveNotice');
        const connectionBadge = byId('lifeConnection');
        const rematchButton = byId('lifeRematch');
        const endButton = byId('lifeEnd');
        const leaveLink = byId('lifeLeave');
        const resultRematch = byId('lifeResultRematch');

        let state = firstState;
        let you = firstYou;
        let connected = false;
        let watching = 0;

        // Changes sent but not yet answered. Updates from the server wait
        // until they're answered, so totals don't jump back and forth.
        let inFlight = 0;
        let waitingState = null;

        const isHost = () => Boolean(you && you.id === state.hostId);
        const seatIndex = () => (you ? state.players.findIndex(player => player.userId === you.id) : -1);
        const canControl = index =>
            connected && state.status === 'active' &&
            Boolean(you && (isHost() || state.players[index].userId === you.id));

        const livePlayers = () => state.players.map(player => ({
            name: player.name,
            picture: player.username ? { name: player.name, avatarUrl: player.avatarUrl } : null,
            life: player.life
        }));

        function render() {
            const players = livePlayers();
            const left = players.filter(player => !isOut(player)).length;
            const people = watching ? ` · ${watching} connected` : '';

            renderBoard(players, {
                canControl,
                decorate: renderClaim,
                status: `${left} of ${players.length} players left${people}`
            });

            const host = isHost();
            undoButton.disabled = !connected || !state.canUndo ||
                !(host || (you && state.lastChangeBy === you.id));

            // Watchers can't change anything, so they don't get Undo.
            undoButton.classList.toggle('d-none', !host && seatIndex() < 0);
            rematchButton.classList.toggle('d-none', !host);
            endButton.classList.toggle('d-none', !host);
            leaveLink.classList.toggle('d-none', host);
            resultRematch.classList.toggle('d-none', !host);
            connectionBadge.classList.toggle('d-none', connected);

            renderNotice();
        }

        // Tells people who can't change everything what they can do.
        function renderNotice() {
            notice.replaceChildren();

            if (isHost()) {
                notice.classList.add('d-none');
                return;
            }

            const asking = you && state.players.find(player => player.claim?.userId === you.id);

            if (!you) {
                const link = document.createElement('a');
                link.href = `/life/${code}/sign-in`;
                link.textContent = 'Sign in';
                notice.append("You're watching. Playing? ", link, ' to claim your seat.');
            } else if (seatIndex() >= 0) {
                notice.append(`You're playing as ${state.players[seatIndex()].name}: you can change your own life total.`);
            } else if (asking) {
                notice.append(`You asked for ${asking.name}'s seat. Waiting for the host to approve.`);
            } else if (state.players.some(player => !player.userId)) {
                notice.append('You\'re watching. Playing? Tap "This is me" on your seat to ask the host for it.');
            } else {
                notice.append("You're watching. Only seated players and the host can change life totals.");
            }

            notice.classList.remove('d-none');
        }

        // Under a panel's name: "This is me", a request waiting for the
        // host (Approve / Decline for the host, Cancel for whoever asked),
        // or Unlink for the host on a linked seat.
        function renderClaim(panel, index) {
            const area = panel.querySelector('.life-claim');
            const player = state.players[index];
            const host = isHost();
            const mine = Boolean(you && player.claim?.userId === you.id);
            const canAsk = Boolean(you && seatIndex() < 0 && !player.userId && !player.claim);
            const canUnlink = host && player.userId && player.userId !== you.id;
            const active = connected && state.status === 'active';

            const signature = [player.userId, player.claim?.userId, host, mine, canAsk, canUnlink, active].join('|');
            if (area.dataset.signature === signature) {
                return;
            }
            area.dataset.signature = signature;
            area.replaceChildren();

            const button = (label, style, action, question) => {
                const element = document.createElement('button');
                element.type = 'button';
                element.className = `btn btn-sm ${style}`;
                element.textContent = label;
                element.disabled = !active;
                element.addEventListener('click', () => {
                    if (!question || confirm(question)) {
                        send({ type: action, player: index });
                    }
                });
                return element;
            };

            const text = (content, style = 'text-body-secondary') => {
                const element = document.createElement('span');
                element.className = `small ${style}`;
                element.textContent = content;
                return element;
            };

            if (state.status !== 'active') {
                return;
            }

            if (player.claim && host) {
                area.append(
                    text(`${player.claim.name} wants this seat`, 'fw-semibold'),
                    button('Approve', 'btn-success', 'approveClaim'),
                    button('Decline', 'btn-outline-light', 'declineClaim')
                );
            } else if (mine) {
                area.append(text('Waiting for the host…'), button('Cancel', 'btn-outline-light', 'cancelClaim'));
            } else if (player.claim) {
                area.append(text('Seat requested'));
            } else if (canAsk) {
                area.append(button('This is me', 'btn-outline-light', 'claim'));
            } else if (canUnlink) {
                area.append(button(
                    'Unlink',
                    'btn-link link-secondary p-0',
                    'release',
                    `Unlink ${player.name}'s account from this seat? They won't be able to change their life anymore.`
                ));
            }
        }

        // Lets the host know about new requests, and whoever asked know
        // the answer.
        function announceSeatChanges(before, after) {
            if (!you) {
                return;
            }

            after.players.forEach((player, index) => {
                const old = before.players[index];

                if (isHost() && player.claim && player.claim.userId !== old?.claim?.userId) {
                    showFlash(`${player.claim.name} wants to take ${player.name}'s seat.`, 'success');
                }

                if (old?.claim?.userId === you.id && !player.claim) {
                    showFlash(
                        player.userId === you.id
                            ? "You're in! You can now change your own life total."
                            : 'The host declined your seat request.',
                        player.userId === you.id ? 'success' : 'danger'
                    );
                }
            });
        }

        function showEnded(message) {
            gameSection.classList.add('d-none');
            byId('lifeEnded').classList.remove('d-none');
            byId('lifeEndedText').textContent = message;

            // This browser no longer has a game to rejoin.
            if (saved.liveCode === code) {
                saved.liveCode = null;
                save();
            }
        }

        function applyState(next) {
            if (!next) {
                return;
            }

            if (next.status === 'ended') {
                state = next;
                showEnded(isHost() ? 'You ended this live game.' : 'The host ended this live game.');
                return;
            }

            const rebuild = next.players.length !== state.players.length;
            announceSeatChanges(state, next);
            state = next;

            if (rebuild) {
                buildBoard(livePlayers(), tap);
            }

            render();
        }

        const receive = next => {
            if (inFlight > 0) {
                waitingState = next;
            } else {
                applyState(next);
            }
        };

        // Sends an action; when every action has been answered, shows the
        // server's latest game.
        function send(action) {
            inFlight++;

            socket.timeout(8000).emit('action', action, (timedOut, reply) => {
                inFlight--;

                if (timedOut) {
                    showFlash("Couldn't reach the game. Trying again…");
                    join();
                } else if (reply?.error) {
                    showFlash(reply.error);
                    if (reply.state) {
                        waitingState = reply.state;
                    }
                }

                if (inFlight === 0 && waitingState) {
                    const next = waitingState;
                    waitingState = null;
                    applyState(next);
                }
            });
        }

        // A tap shows right away; the server confirms or corrects it.
        function tap(index, delta) {
            const player = state.players[index];

            if (!canControl(index) || isOut(player) || isGameOver(state.players)) {
                return;
            }

            player.life += delta;
            render();
            send({ type: 'change', player: index, delta });
        }

        function join() {
            socket.emit('join', code, reply => {
                if (reply?.error === 'missing') {
                    showEnded('This live game no longer exists. Games are kept for a day after their last change.');
                    return;
                }

                if (reply?.error) {
                    showFlash(reply.error);
                    return;
                }

                you = reply.you;
                inFlight = 0;
                waitingState = null;
                applyState(reply.state);
            });
        }

        // The host can find their way back from /life.
        if (firstYou && firstYou.id === firstState.hostId && firstState.status === 'active') {
            saved.liveCode = code;
            save();
        }

        gameSection.classList.remove('d-none');

        if (state.status === 'ended') {
            showEnded('This live game has ended.');
            return;
        }

        buildBoard(livePlayers(), tap);
        render();

        // Closing or leaving the page closes the connection right away, so
        // the "connected" count drops immediately instead of after a timeout.
        const socket = io({ closeOnBeforeunload: true });

        socket.on('connect', () => {
            connected = true;
            join();
        });

        socket.on('disconnect', () => {
            connected = false;
            render();
        });

        socket.on('state', receive);

        socket.on('presence', ({ connected: count }) => {
            watching = count;
            render();
        });

        undoButton.addEventListener('click', () => send({ type: 'undo' }));

        const rematch = () => {
            if (confirm('Start a rematch? Everyone goes back to 40 life.')) {
                send({ type: 'rematch' });
            }
        };
        rematchButton.addEventListener('click', rematch);
        resultRematch.addEventListener('click', rematch);

        endButton.addEventListener('click', () => {
            if (confirm('End this game for everyone?')) {
                send({ type: 'end' });
            }
        });

        // Share: copy the link.
        byId('lifeShareCopy').addEventListener('click', async event => {
            const input = byId('lifeShareUrl');

            try {
                await navigator.clipboard.writeText(input.value);
            } catch {
                input.select();
                document.execCommand('copy');
            }

            event.target.textContent = 'Copied!';
            setTimeout(() => {
                event.target.textContent = 'Copy';
            }, 2000);
        });
    }
})();
