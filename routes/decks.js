const express = require('express');
const Deck = require('../models/deck');
const User = require('../models/user');
const DeckLike = require('../models/deckLike');
const Comment = require('../models/comment');
const { isLoggedIn } = require('../middleware');
const scryfall = require('../services/scryfall');
const rules = require('../services/deckRules');
const importer = require('../services/importer');
const { CONDITIONS, CONDITION_CODES, DEFAULT_CONDITION, findCondition } = require('../services/conditions');
const { getPricesForCards } = require('../services/prices');
const { addMissingArtists } = require('../services/deckArtists');
const { likeCounts, respondToToggle } = require('../services/social');
const { catchAsync, httpError, findOwned, parseQuantity } = require('../utils');
const mongoose = require('mongoose');

// Mounted at /decks. Decks are public to view: anyone with the link can see
// a deck (read-only) and its prices, so it can be shared and listed on its
// owner's profile. Everything else needs a signed-in user, and changes check
// that the deck is theirs. Changes are plain form posts that redirect back
// to the deck builder, with the result shown as a flash message.
const router = express.Router();

const PUBLIC_PATH = /^\/[0-9a-f]{24}(\/prices|\/play)?$/i;

// Most recent comments shown on a deck.
const COMMENTS_SHOWN = 100;

// Seconds a user must wait between comments.
const COMMENT_WAIT_SECONDS = 10;

router.use((req, res, next) => {
    if (req.method === 'GET' && PUBLIC_PATH.test(req.path)) {
        return next();
    }

    isLoggedIn(req, res, next);
});

const BOARD_LABELS = {
    mainboard: 'the deck',
    sideboard: 'the sideboard'
};


// DECKS

// Lists the signed-in user's decks.
router.get('/', catchAsync(async (req, res) => {
    const decks = await Deck.find({ owner: req.user._id }).sort({ updatedAt: -1 });

    const [likes] = await Promise.all([likeCounts(decks), addMissingArtists(decks)]);

    res.render('decks/index', {
        decks: decks.map(deck => ({
            deck,
            validation: rules.validateDeck(deck),
            likes: likes[deck._id] || 0
        }))
    });
}));

// Creates a deck from the New Deck modal: a name and, optionally, a commander.
router.post('/', catchAsync(async (req, res) => {
    const name = (req.body?.name || '').trim();
    const nameProblem = checkDeckName(name);

    if (nameProblem) {
        req.flash('error', nameProblem);
        return res.redirect('/decks');
    }

    const deck = new Deck({ owner: req.user._id, name });

    if (req.body?.scryfallId) {
        const commander = await getSubmittedCard(req);
        const problem = rules.checkAddCommander(deck, commander);

        if (problem) {
            req.flash('error', problem);
            return res.redirect('/decks');
        }

        deck.commanders.push(commander);
    }

    await deck.save();

    req.flash(
        'success',
        deck.commanders.length
            ? `Created ${deck.name}, led by ${deck.commanders[0].name}.`
            : `Created ${deck.name}. Start by choosing a commander.`
    );

    res.redirect(`/decks/${deck._id}`);
}));

// Creates a deck from the New Deck modal with a pasted or uploaded
// decklist. The commander comes from the modal or from the list.
// Responds with JSON: { redirect } on success; errors are plain text.
router.post('/import', catchAsync(async (req, res) => {
    const name = (req.body?.name || '').trim();
    const nameProblem = checkDeckName(name);

    if (nameProblem) {
        throw httpError(400, nameProblem);
    }

    const deck = new Deck({ owner: req.user._id, name });

    if (req.body?.scryfallId) {
        const commander = await getSubmittedCard(req);
        const problem = rules.checkAddCommander(deck, commander);

        if (problem) {
            throw httpError(400, problem);
        }

        deck.commanders.push(commander);
    }

    const result = await importList(deck, req.body?.list);
    await deck.save();

    const total = [...deck.commanders, ...deck.mainboard, ...deck.sideboard]
        .reduce((sum, entry) => sum + (entry.quantity || 1), 0);

    finishImport(req, result, `Created ${deck.name} with ${total} card${total === 1 ? '' : 's'}.`);
    res.json({ redirect: `/decks/${deck._id}` });
}));

// Whether a printing can be a deck's first commander (used by the New Deck
// modal before the form is submitted). Returns { ok, message }.
router.get('/commander-check/:scryfallId', catchAsync(async (req, res) => {
    const card = await getSubmittedCard({ body: { scryfallId: req.params.scryfallId } });
    const problem = rules.checkAddCommander(new Deck(), card);

    res.json({ ok: !problem, message: problem });
}));

// What the deck is worth at each store, for each card's printing, finish,
// condition, and quantity:
//   { deck, sideboard, cards }
// `deck` is the commanders plus the 99; the sideboard is totaled separately.
// For each store they hold
//   { total, unpriced (cards with no price), estimated (any played-card
//     price worked out from Near Mint) }
// `cards` has each card's own price at each store, keyed by entry id:
//   { tcgplayer: { price, estimated, url }, cardKingdom: { ... } }
router.get('/:id/prices', catchAsync(async (req, res) => {
    const deck = await findViewableDeck(req);

    const entries = [
        ...deck.commanders.map(entry => ({ entry, part: 'deck' })),
        ...deck.mainboard.map(entry => ({ entry, part: 'deck' })),
        ...deck.sideboard.map(entry => ({ entry, part: 'sideboard' }))
    ];

    const prices = await getPricesForCards(entries.map(({ entry }) => ({
        id: String(entry._id),
        scryfallId: entry.scryfallId,
        finish: entry.finish,
        condition: entry.condition
    })));

    const emptyTotals = () => ({
        tcgplayer: { total: 0, unpriced: 0, estimated: false },
        cardKingdom: { total: 0, unpriced: 0, estimated: false }
    });

    const totals = { deck: emptyTotals(), sideboard: emptyTotals() };

    for (const { entry, part } of entries) {
        for (const [store, storeTotal] of Object.entries(totals[part])) {
            const price = prices[String(entry._id)]?.[store];

            if (price?.price == null) {
                storeTotal.unpriced += entry.quantity;
                continue;
            }

            storeTotal.total += price.price * entry.quantity;
            storeTotal.estimated = storeTotal.estimated || price.estimated;
        }
    }

    // Whole cents, so floating-point sums don't show as $12.3000000001.
    for (const part of Object.values(totals)) {
        for (const storeTotal of Object.values(part)) {
            storeTotal.total = Math.round(storeTotal.total * 100) / 100;
        }
    }

    const cards = Object.fromEntries(
        Object.entries(prices).map(([id, cardPrices]) => [id, {
            tcgplayer: pickPrice(cardPrices.tcgplayer),
            cardKingdom: pickPrice(cardPrices.cardKingdom)
        }])
    );

    res.json({ ...totals, cards });
}));

const pickPrice = ({ price, estimated, url } = {}) => ({ price, estimated, url });

// Playtest: draw and play the deck solo in the browser
// (public/javascripts/playtest.js). Anyone who can view the deck can.
router.get('/:id/play', catchAsync(async (req, res) => {
    const deck = await findViewableDeck(req);
    const card = entry => ({
        name: entry.name,
        typeLine: entry.typeLine,
        manaCost: entry.manaCost,
        imageUrl: entry.imageUrl,
        backImageUrl: entry.backImageUrl
    });

    res.render('decks/play', {
        deck,
        playDeck: {
            id: String(deck._id),
            name: deck.name,
            // A saved game is only continued if the deck hasn't changed.
            version: deck.updatedAt ? deck.updatedAt.getTime() : 0,
            commanders: deck.commanders.map(card),
            cards: deck.mainboard.map(entry => ({ ...card(entry), quantity: entry.quantity }))
        }
    });
}));

// The deck builder for its owner; a read-only view for everyone else.
router.get('/:id', catchAsync(async (req, res) => {
    const deck = await findViewableDeck(req);
    const validation = rules.validateDeck(deck);
    const canEdit = Boolean(req.user && deck.owner.equals(req.user._id));

    const [owner, likeCount, liked, comments, commentCount] = await Promise.all([
        User.findById(deck.owner, 'username displayName'),
        DeckLike.countDocuments({ deck: deck._id }),
        req.user ? DeckLike.exists({ deck: deck._id, user: req.user._id }) : null,
        Comment.find({ deck: deck._id })
            .sort({ createdAt: -1 })
            .limit(COMMENTS_SHOWN)
            .populate('author', 'username displayName avatarUpdatedAt'),
        Comment.countDocuments({ deck: deck._id })
    ]);

    const problemsByEntry = Object.fromEntries(
        validation.problems
            .filter(problem => problem.entryId)
            .map(problem => [problem.entryId, problem.message])
    );

    res.render('decks/show', {
        deck,
        canEdit,
        owner,
        likeCount,
        liked: Boolean(liked),
        comments,
        commentCount,
        commentDraft: req.flash('commentDraft')[0] || '',
        commentMaxLength: Comment.COMMENT_MAX_LENGTH,
        validation,
        mainboardGroups: rules.groupByCategory(deck.mainboard),
        sideboardGroups: rules.groupByCategory(deck.sideboard),
        problemsByEntry,
        allowsMultiple: entry => rules.copyLimit(entry) > 1,
        conditions: CONDITIONS,
        conditionLabel: code => findCondition(code)?.label || '',
        DECK_SIZE: rules.DECK_SIZE,
        SIDEBOARD_SIZE: rules.SIDEBOARD_SIZE
    });
}));

// Renames a deck.
router.patch('/:id', catchAsync(async (req, res) => {
    const deck = await findOwnedDeck(req);
    const name = (req.body?.name || '').trim();
    const nameProblem = checkDeckName(name);

    if (nameProblem) {
        return redirectWithError(req, res, deck, nameProblem);
    }

    deck.name = name;
    await deck.save();

    req.flash('success', 'Deck renamed.');
    res.redirect(`/decks/${deck._id}`);
}));

router.delete('/:id', catchAsync(async (req, res) => {
    const deck = await findOwnedDeck(req);

    await deck.deleteOne();
    await Promise.all([
        DeckLike.deleteMany({ deck: deck._id }),
        Comment.deleteMany({ deck: deck._id })
    ]);

    req.flash('success', `Deleted ${deck.name}.`);
    res.redirect('/decks');
}));


// LIKES AND COMMENTS
// Anyone signed in can like or comment on any deck (the router requires a
// signed-in user for everything but viewing).

// Visitors' "Sign in to like/comment" links come here: signing in returns
// them to this address, which sends them back to the deck.
router.get('/:id/sign-in', (req, res) => {
    const hash = req.query.then === 'comments' ? '#deckComments' : '';
    res.redirect(`/decks/${encodeURIComponent(req.params.id)}${hash}`);
});

// Likes a deck. Owners can't like their own.
router.post('/:id/like', catchAsync(async (req, res) => {
    const deck = await findViewableDeck(req);

    if (deck.owner.equals(req.user._id)) {
        throw httpError(400, "You can't like your own deck.");
    }

    await DeckLike.updateOne(
        { deck: deck._id, user: req.user._id },
        { $setOnInsert: { deck: deck._id, user: req.user._id } },
        { upsert: true }
    );

    respondToToggle(req, res, {
        active: true,
        count: await DeckLike.countDocuments({ deck: deck._id })
    }, `/decks/${deck._id}`);
}));

// Removes the signed-in user's like.
router.delete('/:id/like', catchAsync(async (req, res) => {
    const deck = await findViewableDeck(req);

    await DeckLike.deleteOne({ deck: deck._id, user: req.user._id });

    respondToToggle(req, res, {
        active: false,
        count: await DeckLike.countDocuments({ deck: deck._id })
    }, `/decks/${deck._id}`);
}));

// Adds a comment.
router.post('/:id/comments', catchAsync(async (req, res) => {
    const deck = await findViewableDeck(req);
    const body = String(req.body?.body || '').trim();

    const failWith = message => {
        req.flash('error', message);
        req.flash('commentDraft', body);
        res.redirect(`/decks/${deck._id}#deckComments`);
    };

    if (!body) {
        return failWith('Write something to comment.');
    }

    if (body.length > Comment.COMMENT_MAX_LENGTH) {
        return failWith(`Comments can be at most ${Comment.COMMENT_MAX_LENGTH} characters.`);
    }

    const recent = await Comment.exists({
        author: req.user._id,
        createdAt: { $gt: new Date(Date.now() - COMMENT_WAIT_SECONDS * 1000) }
    });

    if (recent) {
        return failWith('Please wait a few seconds before commenting again.');
    }

    const comment = await Comment.create({ deck: deck._id, author: req.user._id, body });

    res.redirect(`/decks/${deck._id}#comment-${comment._id}`);
}));

// Deletes a comment. Its author or the deck's owner can.
router.delete('/:id/comments/:commentId', catchAsync(async (req, res) => {
    const deck = await findViewableDeck(req);

    if (!mongoose.isValidObjectId(req.params.commentId)) {
        throw httpError(400, 'Invalid comment ID.');
    }

    const comment = await Comment.findOne({ _id: req.params.commentId, deck: deck._id });

    if (!comment) {
        throw httpError(404, 'Comment not found.');
    }

    if (!comment.author.equals(req.user._id) && !deck.owner.equals(req.user._id)) {
        throw httpError(403, "You can't delete that comment.");
    }

    await comment.deleteOne();

    req.flash('success', 'Comment deleted.');
    res.redirect(`/decks/${deck._id}#deckComments`);
}));


// Adds a pasted or uploaded decklist to this deck. Responds with JSON:
// { redirect } on success; errors are plain text.
router.post('/:id/import', catchAsync(async (req, res) => {
    const deck = await findOwnedDeck(req);
    const result = await importList(deck, req.body?.list);

    await deck.save();

    finishImport(req, result, `Imported ${result.count} card${result.count === 1 ? '' : 's'} into ${deck.name}.`);
    res.json({ redirect: `/decks/${deck._id}` });
}));


// COMMANDERS

router.post('/:id/commanders', catchAsync(async (req, res) => {
    const deck = await findOwnedDeck(req);
    const card = await getSubmittedCard(req);

    const problem = rules.checkAddCommander(deck, card);

    if (problem) {
        return redirectWithError(req, res, deck, problem);
    }

    deck.commanders.push(card);
    await deck.save();

    req.flash('success', `${card.name} is now ${deck.commanders.length > 1 ? 'a' : 'your'} commander.`);
    res.redirect(`/decks/${deck._id}`);
}));

router.delete('/:id/commanders/:entryId', catchAsync(async (req, res) => {
    const deck = await findOwnedDeck(req);
    const commander = deck.commanders.id(req.params.entryId);

    if (!commander) {
        throw httpError(404, 'Commander not found.');
    }

    commander.deleteOne();
    await deck.save();

    req.flash('success', `Removed ${commander.name} as a commander.`);
    res.redirect(`/decks/${deck._id}`);
}));

// Changes which printing, finish, or condition of a commander the deck uses.
router.patch('/:id/commanders/:entryId', catchAsync(async (req, res) => {
    const deck = await findOwnedDeck(req);
    const { entry } = findEntry(deck, req.params.entryId, ['commanders']);

    await changePrinting(req, entry);
    await deck.save();

    req.flash('success', `Changed ${entry.name} to ${formatPrinting(entry)}.`);
    res.redirect(`/decks/${deck._id}`);
}));


// DECK AND SIDEBOARD CARDS

// Adds a card to the deck or the sideboard.
router.post('/:id/cards', catchAsync(async (req, res) => {
    const deck = await findOwnedDeck(req);
    const board = parseBoard(req.body?.board);
    const quantity = parseQuantity(req.body?.quantity ?? 1);
    const card = await getSubmittedCard(req);

    const problem = rules.checkAddCard(deck, card, board, quantity);

    if (problem) {
        return redirectWithError(req, res, deck, problem);
    }

    addToBoard(deck, card, board, quantity);
    await deck.save();

    req.flash('success', `Added ${quantity > 1 ? `${quantity} × ` : ''}${card.name} to ${BOARD_LABELS[board]}.`);
    res.redirect(`/decks/${deck._id}`);
}));

// Changes a card in the deck or sideboard. `action` is one of:
//   increment / decrement  add or remove one copy
//   move                   move it between the deck and the sideboard
//   printing               switch to another printing, finish, or condition
//                          (scryfallId, finish, condition)
router.patch('/:id/cards/:entryId', catchAsync(async (req, res) => {
    const deck = await findOwnedDeck(req);
    const { entry, board } = findEntry(deck, req.params.entryId);
    const otherBoard = board === 'mainboard' ? 'sideboard' : 'mainboard';

    switch (req.body?.action) {
        case 'increment': {
            const problem = rules.checkAddCard(deck, entry, board);

            if (problem) {
                return redirectWithError(req, res, deck, problem);
            }

            entry.quantity += 1;
            break;
        }

        case 'decrement':
            if (entry.quantity > 1) {
                entry.quantity -= 1;
            } else {
                entry.deleteOne();
            }
            break;

        case 'move': {
            const problem = rules.checkRoom(deck, otherBoard, entry.quantity);

            if (problem) {
                return redirectWithError(req, res, deck, problem);
            }

            const existing = deck[otherBoard].find(other => other.oracleId === entry.oracleId);

            if (existing) {
                existing.quantity += entry.quantity;
            } else {
                deck[otherBoard].push(entry.toObject());
            }

            entry.deleteOne();
            req.flash('success', `Moved ${entry.name} to ${BOARD_LABELS[otherBoard]}.`);
            break;
        }

        case 'printing':
            await changePrinting(req, entry);
            req.flash('success', `Changed ${entry.name} to ${formatPrinting(entry)}.`);
            break;

        default:
            throw httpError(400, 'Unknown card action.');
    }

    await deck.save();
    res.redirect(`/decks/${deck._id}`);
}));

router.delete('/:id/cards/:entryId', catchAsync(async (req, res) => {
    const deck = await findOwnedDeck(req);
    const { entry, board } = findEntry(deck, req.params.entryId);

    entry.deleteOne();
    await deck.save();

    req.flash('success', `Removed ${entry.name} from ${BOARD_LABELS[board]}.`);
    res.redirect(`/decks/${deck._id}`);
}));


// HELPERS

// Adds copies of a card to the deck or sideboard. Another printing of a card
// already on that board just adds copies to it.
function addToBoard(deck, card, board, quantity) {
    const existing = deck[board].find(entry => entry.oracleId === card.oracleId);

    if (existing) {
        existing.quantity += quantity;
    } else {
        deck[board].push({ ...card, quantity });
    }
}

// Adds every card in a decklist to the deck, following the deck rules.
// Commanders come first (from a "Commander" section, *CMDR*, or Archidekt's
// [Commander] category); cards that break a rule are skipped or added in
// part, and listed in `problems`. Returns { count, problems }.
async function importList(deck, text) {
    const parsed = importer.parseList(text);

    if (parsed.error) {
        throw httpError(400, parsed.error);
    }

    const entries = parsed.entries.filter(entry => entry.section !== 'skip');
    await importer.findPrintings(entries);

    const commandersBefore = deck.commanders.length;
    const ruleProblems = [];
    const found = entries
        .filter(entry => entry.printing)
        .map(entry => ({
            entry,
            card: {
                ...scryfall.toCardData(entry.printing),
                finish: entry.finish,
                condition: entry.condition || DEFAULT_CONDITION
            }
        }));

    if (found.length === 0) {
        throw httpError(400, 'None of the cards in that list could be found.');
    }

    // MTGO-style lists put the commander alone in the sideboard.
    const marked = found.filter(({ entry }) => entry.section === 'commander');
    const sideboard = found.filter(({ entry }) => entry.section === 'sideboard');

    if (
        deck.commanders.length === 0 &&
        marked.length === 0 &&
        parsed.mtgoStyle &&
        sideboard.length <= 2 &&
        sideboard.every(({ card }) => rules.canBeCommander(card) || rules.isBackground(card))
    ) {
        sideboard.forEach(({ entry }) => { entry.section = 'commander'; });
    }

    const isCommander = card =>
        deck.commanders.some(commander => commander.oracleId === card.oracleId);

    // Backgrounds can only join a commander that chooses one, so they go last.
    const commanders = found
        .filter(({ entry }) => entry.section === 'commander')
        .sort((a, b) => rules.isBackground(a.card) - rules.isBackground(b.card));

    const commanderProblems = entries
        .filter(entry => entry.section === 'commander' && !entry.printing)
        .map(entry => `Couldn't find your commander "${entry.name}".`);

    for (const { entry, card } of commanders) {
        if (isCommander(card)) {
            entry.skipped = true;
            continue;
        }

        const problem = rules.checkAddCommander(deck, card);

        if (problem) {
            entry.skipped = true;
            commanderProblems.push(problem);
            ruleProblems.push(`${entry.line} — ${problem}`);
        } else {
            deck.commanders.push(card);
        }
    }

    // Nothing is saved without a commander, so say why the listed one failed.
    if (deck.commanders.length === 0 && commanderProblems.length) {
        throw httpError(400, commanderProblems.join(' '));
    }

    if (deck.commanders.length === 0) {
        throw httpError(
            400,
            "Couldn't tell which card is your commander. Choose one, put it " +
            'under a "Commander" heading, or add *CMDR* to its line.'
        );
    }

    let count = deck.commanders.length - commandersBefore;

    for (const { entry, card } of found) {
        if (entry.section === 'commander') {
            continue;
        }

        // Commanders are often listed with the rest of the deck too.
        if (isCommander(card)) {
            entry.skipped = true;
            continue;
        }

        const board = entry.section === 'sideboard' ? 'sideboard' : 'mainboard';
        const problem = rules.checkAddCard(deck, card, board, entry.quantity);

        // Too many copies or not enough room: add as many as fit.
        let quantity = problem ? 0 : entry.quantity;

        if (problem) {
            for (let fewer = entry.quantity - 1; fewer > 0; fewer -= 1) {
                if (!rules.checkAddCard(deck, card, board, fewer)) {
                    quantity = fewer;
                    break;
                }
            }

            entry.skipped = quantity === 0;
            ruleProblems.push(
                `${entry.line} — ${quantity ? `added ${quantity}: ` : ''}${problem}`
            );
        }

        if (quantity) {
            addToBoard(deck, card, board, quantity);
            count += quantity;
        }
    }

    return {
        count,
        problems: [...importer.listProblems(parsed, entries), ...ruleProblems]
    };
}

// Sets the flash messages shown after an import.
function finishImport(req, { problems }, message) {
    req.flash('success', message);
    importer.flashProblems(req, problems);
}


// The deck from the :id route parameter, if it belongs to the signed-in user.
function findOwnedDeck(req) {
    return findOwned(Deck, req.params.id, req.user._id, 'deck');
}

// The deck from the :id route parameter, whoever owns it (for viewing).
async function findViewableDeck(req) {
    if (!mongoose.isValidObjectId(req.params.id)) {
        throw httpError(400, 'Invalid deck ID.');
    }

    const deck = await Deck.findById(req.params.id);

    if (!deck) {
        throw httpError(404, 'Deck not found.');
    }

    return deck;
}

// A card in one of the deck's lists, and which list it is in.
function findEntry(deck, entryId, boards = ['mainboard', 'sideboard']) {
    for (const board of boards) {
        const entry = deck[board].id(entryId);

        if (entry) {
            return { entry, board };
        }
    }

    throw httpError(404, 'Card not found in this deck.');
}

function checkDeckName(name) {
    if (!name) {
        return 'Give your deck a name.';
    }

    return name.length > 60 ? 'Deck names must be 60 characters or fewer.' : null;
}

function parseBoard(value) {
    if (!BOARD_LABELS[value]) {
        throw httpError(400, 'Cards can only be added to the deck or the sideboard.');
    }

    return value;
}

// Loads the Scryfall printing named by the submitted scryfallId, as deck card
// data. Uses the submitted finish if given (it must exist for that printing),
// otherwise nonfoil when available, and the submitted condition (Near Mint
// when not given).
async function getSubmittedCard(req) {
    const scryfallId = (req.body?.scryfallId || '').trim();

    if (!scryfall.isScryfallId(scryfallId)) {
        throw httpError(400, 'Choose a card first.');
    }

    const printing = await scryfall.getPrinting(scryfallId);
    const finishes = printing.finishes || [];
    const finish = req.body?.finish || (finishes.includes('nonfoil') ? 'nonfoil' : finishes[0]);

    if (!finishes.includes(finish)) {
        throw httpError(400, 'That finish is not available for this printing.');
    }

    const condition = (req.body?.condition || DEFAULT_CONDITION).trim().toUpperCase();

    if (!CONDITION_CODES.includes(condition)) {
        throw httpError(400, 'Invalid condition.');
    }

    return { ...scryfall.toCardData(printing), finish, condition };
}

// Switches a deck card to the submitted printing, finish, and condition of the
// same card.
async function changePrinting(req, entry) {
    const card = await getSubmittedCard(req);

    if (card.oracleId !== entry.oracleId) {
        throw httpError(400, `Choose a printing of ${entry.name}.`);
    }

    entry.set({ ...card, quantity: entry.quantity });
}

// "Commander Legends (CMR) #530, foil, Lightly Played"
function formatPrinting(entry) {
    const finish = entry.finish === 'nonfoil' ? '' : `, ${entry.finish}`;
    const condition = entry.condition && entry.condition !== DEFAULT_CONDITION
        ? `, ${findCondition(entry.condition).label}`
        : '';

    return `${entry.setName} (${entry.setCode.toUpperCase()}) #${entry.collectorNumber}${finish}${condition}`;
}

function redirectWithError(req, res, deck, message) {
    req.flash('error', message);
    res.redirect(`/decks/${deck._id}`);
}


module.exports = router;
