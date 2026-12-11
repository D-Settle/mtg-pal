const express = require('express');
const Deck = require('../models/deck');
const scryfall = require('../services/scryfall');
const rules = require('../services/deckRules');
const { catchAsync, httpError, findOwned, parseQuantity } = require('../utils');

// Every route here is mounted at /decks and requires a signed-in user
// (see app.js). Changes to a deck are plain form posts that redirect back
// to the deck builder, with the result shown as a flash message.
const router = express.Router();

const BOARD_LABELS = {
    mainboard: 'the deck',
    sideboard: 'the sideboard'
};


// DECKS

// Lists the signed-in user's decks.
router.get('/', catchAsync(async (req, res) => {
    const decks = await Deck.find({ owner: req.user._id }).sort({ updatedAt: -1 });

    res.render('decks/index', {
        decks: decks.map(deck => ({ deck, validation: rules.validateDeck(deck) }))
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

// Whether a printing can be a deck's first commander (used by the New Deck
// modal before the form is submitted). Returns { ok, message }.
router.get('/commander-check/:scryfallId', catchAsync(async (req, res) => {
    const card = await getSubmittedCard({ body: { scryfallId: req.params.scryfallId } });
    const problem = rules.checkAddCommander(new Deck(), card);

    res.json({ ok: !problem, message: problem });
}));

// The deck builder.
router.get('/:id', catchAsync(async (req, res) => {
    const deck = await findOwnedDeck(req);
    const validation = rules.validateDeck(deck);

    const problemsByEntry = Object.fromEntries(
        validation.problems
            .filter(problem => problem.entryId)
            .map(problem => [problem.entryId, problem.message])
    );

    res.render('decks/show', {
        deck,
        validation,
        mainboardGroups: rules.groupByCategory(deck.mainboard),
        sideboardGroups: rules.groupByCategory(deck.sideboard),
        problemsByEntry,
        allowsMultiple: entry => rules.copyLimit(entry) > 1,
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

    req.flash('success', `Deleted ${deck.name}.`);
    res.redirect('/decks');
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

// Changes which printing (and finish) of a commander the deck uses.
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

    // Another printing of a card already on this board just adds copies.
    const existing = deck[board].find(entry => entry.oracleId === card.oracleId);

    if (existing) {
        existing.quantity += quantity;
    } else {
        deck[board].push({ ...card, quantity });
    }

    await deck.save();

    req.flash('success', `Added ${quantity > 1 ? `${quantity} × ` : ''}${card.name} to ${BOARD_LABELS[board]}.`);
    res.redirect(`/decks/${deck._id}`);
}));

// Changes a card in the deck or sideboard. `action` is one of:
//   increment / decrement  add or remove one copy
//   move                   move it between the deck and the sideboard
//   printing               switch to another printing/finish (scryfallId, finish)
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

// The deck from the :id route parameter, if it belongs to the signed-in user.
function findOwnedDeck(req) {
    return findOwned(Deck, req.params.id, req.user._id, 'deck');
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
// otherwise nonfoil when available.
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

    return { ...scryfall.toCardData(printing), finish };
}

// Switches a deck card to the submitted printing and finish of the same card.
async function changePrinting(req, entry) {
    const card = await getSubmittedCard(req);

    if (card.oracleId !== entry.oracleId) {
        throw httpError(400, `Choose a printing of ${entry.name}.`);
    }

    entry.set({ ...card, quantity: entry.quantity });
}

// "Commander Legends (CMR) #530, foil"
function formatPrinting(entry) {
    const finish = entry.finish === 'nonfoil' ? '' : `, ${entry.finish}`;

    return `${entry.setName} (${entry.setCode.toUpperCase()}) #${entry.collectorNumber}${finish}`;
}

function redirectWithError(req, res, deck, message) {
    req.flash('error', message);
    res.redirect(`/decks/${deck._id}`);
}


module.exports = router;
