// Solo playtest of a deck (views/decks/play.ejs).
//
// The 99 are shuffled into a library and the commanders start in the
// command zone. You draw 7, keep or mulligan (casual: every mulligan is a
// fresh 7, nothing goes on the bottom), and play. There are no rules: you
// move the cards.
//
// Tapping a card does its usual move: from your hand it's played, on the
// battlefield it's tapped or untapped, in the command zone it's cast
// (commander tax goes up by 2 each time). Its ⋯ button lists every move.
// Cards can also be dragged: anywhere on the battlefield (a playmat), into
// another zone, or within your hand to reorder it. Undo reverses any move. The game is saved in this browser, per deck; if
// the deck has changed since, a new game starts.

(() => {
    const deck = JSON.parse(document.getElementById('playDeck').textContent);
    const byId = id => document.getElementById(id);

    const STORAGE_KEY = `mtgpal.playtest.${deck.id}`;
    const HAND_SIZE = 7;
    const STARTING_LIFE = 40;
    const UNDO_LIMIT = 100;

    const ZONE_NAMES = {
        library: 'Library',
        hand: 'Hand',
        battlefield: 'Battlefield',
        graveyard: 'Graveyard',
        exile: 'Exile',
        command: 'Command Zone'
    };

    // The game:
    // { version, phase: 'mulligan' | 'play', mulligans,
    //   turn, life, nextId, topZ,
    //   cards: { id: { from: ['cards' | 'commanders', index] | null,
    //                  token: { name, row } | null, tapped, flipped, casts,
    //                  x, y, z } },
    //   zones: { library, hand, battlefield, graveyard, exile, command } }
    // Zones list card ids; a library's top card is first. A card on the
    // battlefield has a spot on the mat: x and y place its center, as a
    // share of the mat's width and height, and z stacks it (the highest z,
    // topZ, is on top).
    let game = null;
    let undoStack = [];


    // RANDOM: a fair shuffle using the browser's secure random numbers.

    function randomBelow(limit) {
        const range = Math.floor(0x100000000 / limit) * limit;
        const buffer = new Uint32Array(1);

        do {
            crypto.getRandomValues(buffer);
        } while (buffer[0] >= range);

        return buffer[0] % limit;
    }

    function shuffle(list) {
        for (let index = list.length - 1; index > 0; index--) {
            const other = randomBelow(index + 1);
            [list[index], list[other]] = [list[other], list[index]];
        }
    }


    // CARDS

    // What a card is: from the deck, or a token.
    function info(id) {
        const card = game.cards[id];

        if (card.token) {
            return {
                name: card.token.name,
                typeLine: card.token.row === 'creatures' ? 'Token Creature' : 'Token',
                token: true
            };
        }

        const [list, index] = card.from;
        return { ...deck[list][index], commander: list === 'commanders' };
    }

    // The type line of the face showing ("Creature — Elf // Land" has two).
    function faceType(id) {
        const faces = (info(id).typeLine || '').split(' // ');
        return (game.cards[id].flipped && faces[1]) || faces[0];
    }

    // Which battlefield row a card goes in.
    function rowOf(id) {
        const card = game.cards[id];

        if (card.token) {
            return card.token.row;
        }

        const type = faceType(id);

        if (/\bCreature\b/.test(type)) {
            return 'creatures';
        }

        return /\bLand\b/.test(type) ? 'lands' : 'other';
    }

    function zoneOf(id) {
        return Object.keys(game.zones).find(zone => game.zones[zone].includes(id));
    }


    // SAVING AND UNDO

    function save() {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(game));
        } catch {
            // Private browsing or full storage: the game still works, unsaved.
        }
    }

    function load() {
        try {
            const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
            if (!saved || saved.version !== deck.version || !saved.zones) {
                return null;
            }

            // A game saved while choosing cards for the bottom (no longer
            // a step): carry on playing.
            if (saved.phase === 'bottom') {
                saved.phase = 'play';
                saved.turn = 1;
            }

            return saved;
        } catch {
            return null;
        }
    }

    // Every move goes through here: remember the game before it (for Undo),
    // make the move, save, redraw.
    function act(move) {
        const before = JSON.stringify(game);

        if (move() === false) {
            return;
        }

        placeNew();
        undoStack.push(before);
        if (undoStack.length > UNDO_LIMIT) {
            undoStack.shift();
        }

        save();
        render();
    }

    function undo() {
        const before = undoStack.pop();

        if (before) {
            game = JSON.parse(before);
            save();
            render();
        }
    }


    // MOVES

    function newGame() {
        const cards = {};
        const library = [];
        const command = [];
        let nextId = 1;

        deck.cards.forEach((card, index) => {
            for (let copy = 0; copy < (card.quantity || 1); copy++) {
                const id = `c${nextId++}`;
                cards[id] = { from: ['cards', index], token: null, tapped: false, flipped: false };
                library.push(id);
            }
        });

        deck.commanders.forEach((card, index) => {
            const id = `c${nextId++}`;
            cards[id] = { from: ['commanders', index], token: null, tapped: false, flipped: false, casts: 0 };
            command.push(id);
        });

        shuffle(library);

        game = {
            version: deck.version,
            phase: 'mulligan',
            mulligans: 0,
            turn: 0,
            life: STARTING_LIFE,
            nextId,
            topZ: 0,
            cards,
            zones: { library, hand: [], battlefield: [], graveyard: [], exile: [], command }
        };

        draw(HAND_SIZE);
        undoStack = [];
        save();
        render();
    }

    function draw(count = 1) {
        for (let drawn = 0; drawn < count && game.zones.library.length; drawn++) {
            game.zones.hand.push(game.zones.library.shift());
        }
    }

    // Moves a card to a zone. Library: to the top unless bottom is set.
    // Leaving the battlefield untaps and unflips it; a token that leaves
    // the battlefield is gone.
    function moveTo(id, zone, { bottom = false } = {}) {
        const from = zoneOf(id);
        const card = game.cards[id];

        if (from) {
            game.zones[from] = game.zones[from].filter(other => other !== id);
        }

        if (zone !== 'battlefield') {
            card.tapped = false;
            card.flipped = false;
        }

        // A new spot on the battlefield (see placeNew), none elsewhere.
        if (zone !== from) {
            delete card.x;
            delete card.y;
            delete card.z;
        }

        if (card.token && zone !== 'battlefield') {
            delete game.cards[id];
            return;
        }

        if (zone === 'library' && !bottom) {
            game.zones.library.unshift(id);
        } else {
            game.zones[zone].push(id);
        }
    }

    function cast(id) {
        game.cards[id].casts = (game.cards[id].casts || 0) + 1;
        moveTo(id, 'battlefield');
    }

    function mulligan() {
        game.zones.library.push(...game.zones.hand);
        game.zones.hand = [];
        shuffle(game.zones.library);
        draw(HAND_SIZE);
        game.mulligans++;
    }

    // Keeping the hand starts turn 1.
    function keep() {
        game.phase = 'play';
        game.turn = 1;
    }

    // Next turn: untap everything and draw.
    function nextTurn() {
        game.turn++;
        game.zones.battlefield.forEach(id => {
            game.cards[id].tapped = false;
        });
        draw(1);
    }

    function createTokens(name, row, count) {
        for (let made = 0; made < count; made++) {
            const id = `t${game.nextId++}`;
            game.cards[id] = { from: null, token: { name, row }, tapped: false, flipped: false };
            game.zones.battlefield.push(id);
        }
    }


    // THE PLAYMAT

    const mat = byId('ptMat');

    // The mat's box on screen and the size of a card on it, in pixels.
    function matMetrics() {
        const box = mat.getBoundingClientRect();
        const probe = byId('ptMatProbe');

        return {
            box,
            width: box.width || 900,
            height: box.height || 480,
            cardWidth: probe.offsetWidth || 88,
            cardHeight: probe.offsetHeight || 123
        };
    }

    // Half a card's size on the mat, sideways if it's tapped.
    function halfSize(id, metrics) {
        const across = metrics.cardWidth / 2;
        const down = metrics.cardHeight / 2;
        return game.cards[id].tapped ? [down, across] : [across, down];
    }

    // Keeps a card's center where the whole card is on the mat.
    function clampSpot(id, x, y, metrics) {
        const [halfX, halfY] = halfSize(id, metrics);
        const keep = (value, half, size) => Math.min(Math.max(value, half), Math.max(size - half, half));
        return [keep(x, halfX, metrics.width) / metrics.width, keep(y, halfY, metrics.height) / metrics.height];
    }

    // Cards new to the battlefield (played by a tap, a menu or a token) get
    // the first free spot, scanning left to right: creatures near the top,
    // lands near the bottom, everything else between. If the mat is full,
    // they're dealt in a fan over the others.
    const PREFERRED_ROW = { creatures: 0.22, other: 0.5, lands: 0.8 };
    const GAP = 8;

    function placeNew() {
        const waiting = game.zones.battlefield.filter(id => game.cards[id].x == null);

        if (waiting.length === 0) {
            return;
        }

        const metrics = matMetrics();
        const { width, height, cardWidth, cardHeight } = metrics;

        // Boxes of the cards already placed, in pixels.
        const taken = game.zones.battlefield
            .filter(id => game.cards[id].x != null)
            .map(id => {
                const [halfX, halfY] = halfSize(id, metrics);
                return { x: game.cards[id].x * width, y: game.cards[id].y * height, halfX, halfY };
            });

        const free = (x, y) => taken.every(box =>
            Math.abs(box.x - x) >= box.halfX + cardWidth / 2 + GAP / 2 ||
            Math.abs(box.y - y) >= box.halfY + cardHeight / 2 + GAP / 2);

        const top = cardHeight / 2 + GAP;
        const bottom = Math.max(height - cardHeight / 2 - GAP, top);
        const columns = [];

        for (let x = cardWidth / 2 + GAP; x <= width - cardWidth / 2; x += cardWidth + GAP) {
            columns.push(x);
        }

        // Every row, nearest the card's preferred row first.
        const rows = [];

        for (let y = top; y <= bottom; y += (cardHeight + GAP) / 2) {
            rows.push(y);
        }

        waiting.forEach((id, index) => {
            const card = game.cards[id];
            const preferred = Math.min(Math.max(PREFERRED_ROW[rowOf(id)] * height, top), bottom);
            const nearest = [...rows].sort((a, b) => Math.abs(a - preferred) - Math.abs(b - preferred));
            let spot = null;

            for (const y of nearest) {
                const x = columns.find(column => free(column, y));

                if (x !== undefined) {
                    spot = [x, y];
                    break;
                }
            }

            if (!spot) {
                spot = [cardWidth / 2 + GAP + ((taken.length + index) * 24) % Math.max(width - cardWidth - GAP * 2, 1), preferred];
            }

            [card.x, card.y] = clampSpot(id, spot[0], spot[1], metrics);
            card.z = ++game.topZ;
            taken.push({ x: spot[0], y: spot[1], halfX: cardWidth / 2, halfY: cardHeight / 2 });
        });
    }


    // DRAWING THE TABLE

    // A card: its picture (or its name, if there's no picture), turned
    // sideways when tapped, with a ⋯ button for every move. A plain card
    // (the top of a pile, which is itself a button) has no buttons.
    function cardElement(id, { menu = true, plain = false } = {}) {
        const card = game.cards[id];
        const about = info(id);
        const element = document.createElement('div');
        element.className = 'pt-card';
        element.dataset.id = id;
        element.classList.toggle('is-tapped', Boolean(card.tapped));
        element.classList.toggle('is-token', Boolean(about.token));

        const face = document.createElement(plain ? 'span' : 'button');
        face.className = 'pt-card-face';

        if (!plain) {
            face.type = 'button';
            face.dataset.action = 'primary';
            face.setAttribute('aria-label', `${about.name}${card.tapped ? ' (tapped)' : ''}`);
        }

        const image = card.flipped && about.backImageUrl ? about.backImageUrl : about.imageUrl;

        if (image) {
            const picture = document.createElement('img');
            picture.src = image;
            picture.alt = '';
            picture.loading = 'lazy';
            picture.draggable = false;
            face.append(picture);
        } else {
            const text = document.createElement('span');
            text.className = 'pt-card-text';

            const name = document.createElement('strong');
            name.textContent = about.name;

            const type = document.createElement('small');
            type.textContent = about.typeLine;

            text.append(name, type);
            face.append(text);
        }

        element.append(face);

        if (menu && !plain) {
            const more = document.createElement('button');
            more.type = 'button';
            more.className = 'pt-card-menu';
            more.dataset.action = 'menu';
            more.textContent = '⋯';
            more.setAttribute('aria-label', `More for ${about.name}`);
            more.setAttribute('aria-haspopup', 'menu');
            element.append(more);
        }

        return element;
    }

    function render() {
        const zones = game.zones;

        byId('ptEmpty').classList.toggle('d-none', deck.cards.length + deck.commanders.length > 0);

        // Toolbar.
        byId('ptTurn').textContent = game.phase === 'play' ? `Turn ${game.turn}` : 'Opening hand';
        byId('ptLife').textContent = game.life;
        byId('ptUndo').disabled = undoStack.length === 0;
        byId('ptNextTurn').disabled = game.phase !== 'play';

        // Mulligans.
        const banner = byId('ptMulligan');
        banner.classList.toggle('d-none', game.phase === 'play');
        byId('ptKeep').classList.toggle('d-none', game.phase !== 'mulligan');
        byId('ptMulliganButton').classList.toggle('d-none', game.phase !== 'mulligan');

        if (game.phase === 'mulligan') {
            byId('ptMulliganText').textContent = game.mulligans === 0
                ? 'Your opening hand. Keep it, or mulligan for a new 7?'
                : `Mulligan ${game.mulligans}: keep this hand, or mulligan for a new 7?`;
        }

        // Command zone, with commander tax.
        byId('ptCommand').replaceChildren(...zones.command.map(id => {
            const element = cardElement(id);
            const casts = game.cards[id].casts || 0;

            if (casts > 0) {
                const tax = document.createElement('span');
                tax.className = 'pt-tax';
                tax.textContent = `Tax +${casts * 2}`;
                element.append(tax);
            }

            return element;
        }));
        byId('ptCommand').closest('.pt-zone').classList.toggle('is-empty', zones.command.length === 0 && deck.commanders.length === 0);

        // Piles.
        byId('ptLibraryCount').textContent = zones.library.length;
        byId('ptLibrary').disabled = zones.library.length === 0 || game.phase !== 'play';
        byId('ptLibrary').classList.toggle('is-empty', zones.library.length === 0);
        byId('ptDraw').disabled = zones.library.length === 0 || game.phase !== 'play';

        ['graveyard', 'exile'].forEach(zone => {
            const name = zone === 'graveyard' ? 'Graveyard' : 'Exile';
            const pile = byId(`pt${name}`);
            const top = zones[zone][zones[zone].length - 1];

            byId(`pt${name}Count`).textContent = zones[zone].length;
            pile.replaceChildren();
            pile.disabled = zones[zone].length === 0;

            if (top) {
                pile.append(cardElement(top, { plain: true }));
            } else {
                const empty = document.createElement('span');
                empty.className = 'pt-pile-empty';
                empty.textContent = 'Empty';
                pile.append(empty);
            }
        });

        // The battlefield: each card at its spot on the mat.
        byId('ptMatHint').classList.toggle('d-none', zones.battlefield.length > 0);
        byId('ptMatCards').replaceChildren(...zones.battlefield.map(id => {
            const card = game.cards[id];
            const element = cardElement(id);
            element.style.setProperty('--x', card.x ?? 0.5);
            element.style.setProperty('--y', card.y ?? 0.5);
            element.style.setProperty('--z', card.z ?? 0);
            return element;
        }));

        // Hand.
        byId('ptHandCount').textContent = zones.hand.length;
        byId('ptHand').replaceChildren(...zones.hand.map(id => cardElement(id)));

        if (zoneModalState) {
            renderZoneModal();
        }
    }


    // TAPPING CARDS

    // A card's usual move.
    function primary(id) {
        const zone = zoneOf(id);

        if (zone === 'hand') {
            if (game.phase === 'play') {
                act(() => moveTo(id, 'battlefield'));
            } else {
                showFlash('Keep or mulligan your opening hand first.', 'info');
            }
        } else if (zone === 'battlefield') {
            act(() => {
                game.cards[id].tapped = !game.cards[id].tapped;
            });
        } else if (zone === 'command') {
            if (game.phase === 'play') {
                act(() => cast(id));
            } else {
                showFlash('Keep or mulligan your opening hand first.', 'info');
            }
        }
    }

    // Every move for a card where it is now.
    function movesFor(id) {
        const zone = zoneOf(id);
        const about = info(id);
        const card = game.cards[id];
        const moves = [{ label: 'View', run: () => viewCard(id), plain: true }];
        const to = (label, target, options) => ({ label, run: () => moveTo(id, target, options) });

        if (zone === 'battlefield') {
            moves.push({ label: card.tapped ? 'Untap' : 'Tap', run: () => { card.tapped = !card.tapped; } });

            if (about.backImageUrl) {
                moves.push({ label: card.flipped ? 'Flip to front' : 'Flip to back', run: () => { card.flipped = !card.flipped; } });
            }

            if (about.token) {
                moves.push({ label: 'Copy token', run: () => createTokens(card.token.name, card.token.row, 1) });
                moves.push({ label: 'Remove token', run: () => moveTo(id, 'graveyard') });
                return moves;
            }
        }

        if (zone === 'command') {
            moves.push({ label: 'Cast', run: () => cast(id), playing: true });
        }

        if (zone !== 'hand') moves.push(to('To hand', 'hand'));
        if (zone !== 'battlefield' && zone !== 'command') moves.push({ ...to(zone === 'hand' ? 'Play' : 'To battlefield', 'battlefield'), playing: true });
        if (zone !== 'graveyard') moves.push(to(zone === 'hand' ? 'Discard' : 'To graveyard', 'graveyard'));
        if (zone !== 'exile') moves.push(to('Exile', 'exile'));
        moves.push(to('Top of library', 'library'));
        moves.push(to('Bottom of library', 'library', { bottom: true }));

        if (about.commander && zone !== 'command') {
            moves.push(to('To command zone', 'command'));
        }

        // Before keeping a hand, cards can only be looked at.
        if (game.phase !== 'play') {
            return moves.filter(move => move.plain);
        }

        return moves;
    }

    // The ⋯ menu, under its button.
    const menu = byId('ptMenu');
    let menuFor = null;

    function openMenu(id, anchor) {
        menuFor = id;
        menu.replaceChildren(...movesFor(id).map(move => {
            const item = document.createElement('button');
            item.type = 'button';
            item.className = 'dropdown-item';
            item.setAttribute('role', 'menuitem');
            item.textContent = move.label;
            item.addEventListener('click', () => {
                closeMenu();
                if (move.plain) {
                    move.run();
                } else {
                    act(move.run);
                }
            });
            return item;
        }));

        menu.classList.add('show');
        const box = anchor.getBoundingClientRect();
        const width = menu.offsetWidth;
        const height = menu.offsetHeight;
        const left = Math.min(box.left + window.scrollX, window.scrollX + document.documentElement.clientWidth - width - 8);
        const below = box.bottom + height + 8 < window.innerHeight;
        menu.style.left = `${Math.max(left, 8)}px`;
        menu.style.top = `${(below ? box.bottom + 4 : box.top - height - 4) + window.scrollY}px`;
        menu.querySelector('button')?.focus();
    }

    function closeMenu() {
        if (menuFor !== null) {
            menu.classList.remove('show');
            menuFor = null;
        }
    }

    document.addEventListener('click', event => {
        if (menuFor !== null && !menu.contains(event.target) && !event.target.closest('[data-action="menu"]')) {
            closeMenu();
        }
    });

    document.addEventListener('keydown', event => {
        if (event.key === 'Escape') {
            closeMenu();
        }
    });

    // Taps on cards anywhere on the table.
    byId('playtest').addEventListener('click', event => {
        const button = event.target.closest('[data-action]');
        const element = button?.closest('.pt-card[data-id]');

        if (!button || !element) {
            return;
        }

        const id = element.dataset.id;

        if (button.dataset.action === 'menu') {
            if (menuFor === id) {
                closeMenu();
            } else {
                openMenu(id, button);
            }
        } else {
            closeMenu();
            primary(id);
        }
    });


    // DRAGGING
    //
    // Press on a card (or the library, graveyard or exile pile, for its top
    // card) and move: a copy of the card follows the pointer, and the zone
    // under it lights up if the card can go there. Let go to move it. A
    // press that barely moves is still a tap. On touch screens, cards in
    // your hand scroll sideways and drag upward.

    const DRAG_DISTANCE = 6;
    // { id, from, pointerId, startX, startY, source, grabX, grabY,
    //   ghost, target, centerX, centerY } while a card is pressed.
    let drag = null;
    let suppressClick = false;

    // Whether a card can be dropped in a zone. Before keeping a hand, only
    // the hand can be rearranged.
    function canDrop(id, from, to) {
        if (game.phase !== 'play') {
            return from === 'hand' && to === 'hand';
        }

        if (to === 'command') {
            return from !== 'command' && Boolean(info(id).commander);
        }

        return to !== from || to === 'battlefield' || to === 'hand';
    }

    function dropTargetAt(x, y) {
        const target = document.elementFromPoint(x, y)?.closest('[data-drop]');
        return target && canDrop(drag.id, drag.from, target.dataset.drop) ? target : null;
    }

    function startDrag() {
        closeMenu();

        const ghost = cardElement(drag.id, { menu: false });
        ghost.classList.add('pt-ghost');
        ghost.setAttribute('aria-hidden', 'true');
        document.body.append(ghost);

        drag.ghost = ghost;
        drag.source.classList.add('is-dragging');
        document.body.classList.add('pt-is-dragging');
    }

    // The copy follows the pointer, card-sized for where it would land.
    function moveGhost(x, y) {
        const target = dropTargetAt(x, y);

        if (target !== drag.target) {
            drag.target?.classList.remove('is-drop-target');
            target?.classList.add('is-drop-target');
            drag.target = target;
        }

        const width = target?.dataset.drop === 'battlefield' ? matMetrics().cardWidth : drag.width;
        const scale = width / drag.width;
        drag.centerX = x - drag.grabX * scale;
        drag.centerY = y - drag.grabY * scale;

        drag.ghost.style.width = `${width}px`;
        drag.ghost.style.left = `${drag.centerX}px`;
        drag.ghost.style.top = `${drag.centerY}px`;
    }

    function endDrag() {
        drag?.ghost?.remove();
        drag?.source.classList.remove('is-dragging');
        drag?.target?.classList.remove('is-drop-target');
        document.body.classList.remove('pt-is-dragging');
        drag = null;
    }

    // Where in the hand a card dropped at x goes: after every other card
    // whose middle is left of x.
    function handIndexAt(x, id) {
        return [...byId('ptHand').querySelectorAll('.pt-card[data-id]')]
            .filter(element => element.dataset.id !== id)
            .filter(element => {
                const box = element.getBoundingClientRect();
                return box.left + box.width / 2 < x;
            }).length;
    }

    function drop({ id, from, centerX, centerY }, to, x) {
        if (to === 'battlefield') {
            act(() => {
                if (from === 'command') {
                    cast(id);
                } else if (from !== 'battlefield') {
                    moveTo(id, 'battlefield');
                }

                const metrics = matMetrics();
                const card = game.cards[id];
                [card.x, card.y] = clampSpot(id, centerX - metrics.box.left, centerY - metrics.box.top, metrics);
                card.z = ++game.topZ;
            });
        } else if (to === 'hand') {
            const index = handIndexAt(x, id);

            act(() => {
                const before = game.zones.hand.join();
                moveTo(id, 'hand');
                const hand = game.zones.hand.filter(other => other !== id);
                hand.splice(index, 0, id);
                game.zones.hand = hand;

                if (game.zones.hand.join() === before) {
                    return false;
                }
            });
        } else {
            act(() => moveTo(id, to));
        }
    }

    const table = byId('playtest');

    table.addEventListener('pointerdown', event => {
        if (drag || event.button !== 0 || !event.isPrimary) {
            return;
        }

        const pile = event.target.closest('[data-pile]');
        const face = event.target.closest('.pt-card-face[data-action="primary"]');
        let id = null;
        let source = null;

        if (pile) {
            const cards = game.zones[pile.dataset.pile];
            id = pile.dataset.pile === 'library' ? cards[0] : cards[cards.length - 1];
            source = pile;
        } else if (face) {
            source = face.closest('.pt-card[data-id]');
            id = source?.dataset.id;
        }

        if (!id || !game.cards[id]) {
            return;
        }

        const from = zoneOf(id);

        if (game.phase !== 'play' && from !== 'hand') {
            return;
        }

        const box = source.getBoundingClientRect();

        drag = {
            id,
            from,
            pointerId: event.pointerId,
            startX: event.clientX,
            startY: event.clientY,
            source,
            // Where the card was grabbed, from its middle.
            grabX: event.clientX - (box.left + box.width / 2),
            grabY: event.clientY - (box.top + box.height / 2),
            // Its width, untapped (a tapped card's box is sideways).
            width: source.offsetWidth,
            ghost: null,
            target: null
        };
    });

    window.addEventListener('pointermove', event => {
        if (!drag || event.pointerId !== drag.pointerId) {
            return;
        }

        if (!drag.ghost) {
            if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < DRAG_DISTANCE) {
                return;
            }
            startDrag();
        }

        event.preventDefault();
        moveGhost(event.clientX, event.clientY);
    });

    window.addEventListener('pointerup', event => {
        if (!drag || event.pointerId !== drag.pointerId) {
            return;
        }

        const finished = drag;
        const target = finished.ghost && dropTargetAt(event.clientX, event.clientY);

        if (finished.ghost) {
            moveGhost(event.clientX, event.clientY);
            // The click that follows letting go isn't a tap.
            suppressClick = true;
            setTimeout(() => {
                suppressClick = false;
            }, 0);
        }

        endDrag();

        if (target) {
            drop(finished, target.dataset.drop, event.clientX);
        }
    });

    // A touch the browser took over (to scroll) isn't a drag.
    window.addEventListener('pointercancel', event => {
        if (drag && event.pointerId === drag.pointerId) {
            endDrag();
        }
    });

    window.addEventListener('click', event => {
        if (suppressClick) {
            suppressClick = false;
            event.preventDefault();
            event.stopPropagation();
        }
    }, true);


    // A CARD, BIG

    const cardModal = byId('ptCardModal');

    function viewCard(id) {
        const about = info(id);
        const body = byId('ptCardBody');
        byId('ptCardTitle').textContent = about.name;
        body.replaceChildren();

        [about.imageUrl, about.backImageUrl].filter(Boolean).forEach(url => {
            const picture = document.createElement('img');
            picture.src = url;
            picture.alt = about.name;
            picture.className = 'pt-card-big';
            body.append(picture);
        });

        if (!about.imageUrl) {
            const text = document.createElement('p');
            text.className = 'mb-0';
            text.textContent = about.typeLine;
            body.append(text);
        }

        bootstrap.Modal.getOrCreateInstance(cardModal).show();
    }

    // On computers: the card under the mouse, big, beside the table.
    const preview = byId('ptPreview');

    byId('playtest').addEventListener('mouseover', event => {
        const element = event.target.closest('.pt-card[data-id]');

        if (!element || !game.cards[element.dataset.id]) {
            return;
        }

        const id = element.dataset.id;
        const about = info(id);
        const url = game.cards[id].flipped && about.backImageUrl ? about.backImageUrl : about.imageUrl;

        if (preview.dataset.id === id + url) {
            return;
        }

        preview.dataset.id = id + url;
        preview.replaceChildren();

        if (url) {
            const picture = document.createElement('img');
            picture.src = url;
            picture.alt = about.name;
            preview.append(picture);
        } else {
            const text = document.createElement('p');
            text.className = 'pt-preview-hint';
            text.textContent = `${about.name}: ${about.typeLine}`;
            preview.append(text);
        }
    });


    // LOOKING THROUGH A ZONE: graveyard, exile, library search, top cards.

    const zoneModal = byId('ptZoneModal');
    const zoneFilter = byId('ptZoneFilter');
    // { zone, ids (the top cards looked at) | null, search }
    let zoneModalState = null;

    function openZone(zone, { ids = null, search = false } = {}) {
        zoneModalState = { zone, ids, search };
        zoneFilter.value = '';
        zoneFilter.classList.toggle('d-none', !search && zone === 'library');
        renderZoneModal();
        bootstrap.Modal.getOrCreateInstance(zoneModal).show();
    }

    function renderZoneModal() {
        const { zone, ids, search } = zoneModalState;
        let list = game.zones[zone];

        if (ids) {
            list = list.filter(id => ids.includes(id));
        }

        // Graveyard and exile: newest first. A search: sorted by name.
        if (zone === 'graveyard' || zone === 'exile') {
            list = [...list].reverse();
        } else if (search) {
            list = [...list].sort((a, b) => info(a).name.localeCompare(info(b).name));
        }

        const filter = zoneFilter.value.trim().toLowerCase();
        const shown = filter ? list.filter(id => info(id).name.toLowerCase().includes(filter)) : list;

        byId('ptZoneTitle').textContent = ids
            ? `Top of library (${list.length} left)`
            : `${ZONE_NAMES[zone]} (${game.zones[zone].length})`;
        byId('ptZoneNote').textContent = search
            ? 'Move the cards you want. The library is shuffled when you close this.'
            : ids
                ? 'Move each card where it goes. Cards you leave here stay on top in this order (the first is the top card).'
                : '';

        byId('ptZoneCards').replaceChildren(...shown.map(id => {
            const tile = document.createElement('div');
            tile.className = 'pt-zone-tile';
            tile.append(cardElement(id, { menu: false }));
            tile.querySelector('.pt-card-face').dataset.view = id;
            tile.querySelector('.pt-card-face').removeAttribute('data-action');

            const actions = document.createElement('div');
            actions.className = 'pt-zone-actions';

            const button = (label, target, options) => {
                const element = document.createElement('button');
                element.type = 'button';
                element.className = 'btn btn-outline-light btn-sm';
                element.textContent = label;
                element.addEventListener('click', () => {
                    // A looked-at card sent to the bottom leaves the top.
                    if (ids && target === 'library' && options?.bottom) {
                        zoneModalState.ids = ids.filter(other => other !== id);
                    }
                    act(() => moveTo(id, target, options));
                });
                return element;
            };

            if (zone !== 'hand') actions.append(button('Hand', 'hand'));
            actions.append(button('Battlefield', 'battlefield'));
            if (zone !== 'graveyard') actions.append(button('Graveyard', 'graveyard'));
            if (zone !== 'exile') actions.append(button('Exile', 'exile'));
            if (zone !== 'library' || ids) actions.append(button('Top', 'library'));
            actions.append(button('Bottom', 'library', { bottom: true }));

            tile.append(actions);
            return tile;
        }));

        if (shown.length === 0) {
            const empty = document.createElement('p');
            empty.className = 'text-body-secondary mb-0';
            empty.textContent = filter ? 'No cards match.' : 'No cards here.';
            byId('ptZoneCards').append(empty);
        }
    }

    zoneFilter.addEventListener('input', renderZoneModal);

    byId('ptZoneCards').addEventListener('click', event => {
        const face = event.target.closest('[data-view]');
        if (face) {
            viewCard(face.dataset.view);
        }
    });

    zoneModal.addEventListener('hidden.bs.modal', () => {
        if (zoneModalState?.search) {
            act(() => shuffle(game.zones.library));
            showFlash('Library shuffled.', 'success');
        }
        zoneModalState = null;
    });

    document.querySelectorAll('[data-zone-view]').forEach(pile => {
        pile.addEventListener('click', () => openZone(pile.dataset.zoneView));
    });


    // BUTTONS

    byId('ptUndo').addEventListener('click', undo);

    byId('ptNewGame').addEventListener('click', () => {
        if (confirm('Start a new game? This one will be lost.')) {
            newGame();
        }
    });

    byId('ptNextTurn').addEventListener('click', () => act(nextTurn));

    byId('ptKeep').addEventListener('click', () => act(keep));
    byId('ptMulliganButton').addEventListener('click', () => act(mulligan));

    const drawOne = () => {
        if (game.phase === 'play' && game.zones.library.length) {
            act(() => draw(1));
        }
    };
    byId('ptDraw').addEventListener('click', drawOne);
    byId('ptLibrary').addEventListener('click', drawOne);

    byId('ptShuffle').addEventListener('click', () => {
        act(() => shuffle(game.zones.library));
        showFlash('Library shuffled.', 'success');
    });

    byId('ptSearch').addEventListener('click', () => openZone('library', { search: true }));

    byId('ptLook').addEventListener('click', () => {
        const count = Math.min(Math.max(Number(byId('ptLookCount').value) || 1, 1), 20);
        openZone('library', { ids: game.zones.library.slice(0, count) });
    });

    byId('ptUntapAll').addEventListener('click', () => act(() => {
        game.zones.battlefield.forEach(id => {
            game.cards[id].tapped = false;
        });
    }));

    document.querySelectorAll('[data-life]').forEach(button => {
        button.addEventListener('click', () => act(() => {
            game.life += Number(button.dataset.life);
        }));
    });

    byId('ptTokenForm').addEventListener('submit', event => {
        event.preventDefault();
        const name = byId('ptTokenName').value.trim().slice(0, 40);
        const count = Math.min(Math.max(Number(byId('ptTokenCount').value) || 1, 1), 50);

        if (!name) {
            return;
        }

        act(() => createTokens(name, byId('ptTokenKind').value, count));
        bootstrap.Modal.getOrCreateInstance(byId('ptTokenModal')).hide();
    });

    // Keys: D draws, Ctrl/⌘+Z undoes (not while typing).
    document.addEventListener('keydown', event => {
        if (event.target.closest('input, textarea, select') || document.querySelector('.modal.show')) {
            return;
        }

        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
            event.preventDefault();
            undo();
        } else if (!event.ctrlKey && !event.metaKey && !event.altKey && event.key.toLowerCase() === 'd') {
            drawOne();
        }
    });


    // START: carry on a saved game, or deal a new one.

    game = load();

    if (game) {
        // Games saved before the playmat: give their cards spots.
        game.topZ ??= 0;
        placeNew();
        render();
    } else {
        if (localStorage.getItem(STORAGE_KEY)) {
            showFlash('This deck has changed since your last game, so a new game has started.', 'info');
        }
        newGame();
    }
})();
