const express = require('express');
const Card = require('../models/card');
const scryfall = require('../services/scryfall');
const { getCardPrices, getPricesForCards } = require('../services/prices');
const { catchAsync, httpError, findOwned, parseQuantity } = require('../utils');

// Every route here is mounted at /cards and requires a signed-in user
// (see app.js). Cards are always looked up by owner as well as id, so
// users can only see and change their own collection.
const router = express.Router();

const FINISHES = Card.schema.path('finish').enumValues;
const RARITIES = Card.schema.path('rarity').enumValues;



// COLLECTION

// Shows every card in the signed-in user's collection.
router.get('/', catchAsync(async (req, res) => {
    const cards = await Card.find({ owner: req.user._id });

    res.render('cards/index', { cards, rarities: RARITIES });
}));

// Adds a card. If the same printing and finish is already in the
// collection, its quantity is increased instead.
router.post('/', catchAsync(async (req, res) => {
    const cardData = await buildCardData(req.body || {});
    const existingCard = await findDuplicate(req.user._id, cardData);

    if (existingCard) {
        existingCard.quantity += cardData.quantity;
        await existingCard.save();
    } else {
        await Card.create({ ...cardData, owner: req.user._id });
    }

    res.redirect('/cards');
}));

// Returns one card as JSON for the Card Details modal.
router.get('/:id/data', catchAsync(async (req, res) => {
    res.json(await findOwnedCard(req));
}));

// Changes a card's printing, finish, and quantity. If another entry already
// has the new printing and finish, the two entries are merged.
router.patch('/:id', catchAsync(async (req, res) => {
    const card = await findOwnedCard(req);
    const cardData = await buildCardData(req.body || {});
    const existingCard = await findDuplicate(req.user._id, cardData, card._id);

    if (existingCard) {
        existingCard.quantity += cardData.quantity;
        await existingCard.save();
        await card.deleteOne();

        return res.json({ success: true, merged: true, cardId: existingCard._id });
    }

    card.set(cardData);
    await card.save();

    res.json({ success: true, merged: false, cardId: card._id });
}));

// Changes only the quantity (used by the quantity boxes, without a reload).
router.patch('/:id/quantity', catchAsync(async (req, res) => {
    const card = await findOwnedCard(req);

    card.quantity = parseQuantity(req.body?.quantity);
    await card.save();

    res.json({ success: true, quantity: card.quantity });
}));

router.delete('/:id', catchAsync(async (req, res) => {
    const card = await findOwnedCard(req);

    await card.deleteOne();

    res.redirect('/cards');
}));


// SCRYFALL LOOKUPS (used while adding and editing cards)

// Card name suggestions while the user types.
router.get('/autocomplete', catchAsync(async (req, res) => {
    const query = (req.query.q || '').trim();

    if (query.length < 2) {
        return res.json([]);
    }

    const names = await scryfall.autocomplete(query);

    res.json(names.filter(hasDistinctFaces));
}));

// The default printing of a card, used to fill the Add Card form.
router.get('/scryfall-card', catchAsync(async (req, res) => {
    const name = (req.query.name || '').trim();

    if (!name) {
        throw httpError(400, 'Please provide a card name.');
    }

    const card = await scryfall.getCardByName(name);

    if (!scryfall.hasImage(card)) {
        throw httpError(404, 'That Scryfall entry does not have a usable card image.');
    }

    res.json(card);
}));

// Every printing of a card, for the Printing dropdowns.
router.get('/printings/:oracleId', catchAsync(async (req, res) => {
    res.json(await scryfall.getPrintings(req.params.oracleId));
}));

// One exact printing, shown when a different printing is selected.
router.get('/printing/:scryfallId', catchAsync(async (req, res) => {
    res.json(await scryfall.getPrinting(req.params.scryfallId));
}));


// PRICES

// TCGplayer and Card Kingdom prices for the whole collection, keyed by card id.
router.get('/prices', catchAsync(async (req, res) => {
    const cards = await Card.find({ owner: req.user._id }, 'scryfallId finish');

    res.json(await getPricesForCards(
        cards.map(card => ({
            id: card._id.toString(),
            scryfallId: card.scryfallId,
            finish: card.finish
        }))
    ));
}));

// TCGplayer and Card Kingdom prices for one printing and finish (used by modals).
router.get('/prices/:scryfallId', catchAsync(async (req, res) => {
    const { scryfallId } = req.params;
    const finish = (req.query.finish || 'nonfoil').trim();

    if (!scryfall.isScryfallId(scryfallId)) {
        throw httpError(400, 'Invalid Scryfall printing ID.');
    }

    if (!FINISHES.includes(finish)) {
        throw httpError(400, 'Invalid finish.');
    }

    res.json(await getCardPrices(scryfallId, finish));
}));


// HELPERS

// The card from the :id route parameter, if it belongs to the signed-in user.
function findOwnedCard(req) {
    return findOwned(Card, req.params.id, req.user._id, 'card');
}

// Another entry in the user's collection with the same printing and finish.
function findDuplicate(ownerId, { scryfallId, finish }, excludeId) {
    return Card.findOne({
        owner: ownerId,
        scryfallId,
        finish,
        ...(excludeId && { _id: { $ne: excludeId } })
    });
}

// Validates a submitted printing, finish, and quantity, and builds the
// full card from that Scryfall printing.
async function buildCardData(body) {
    const scryfallId = (body.scryfallId || '').trim();
    const finish = (body.finish || '').trim();
    const quantity = parseQuantity(body.quantity);

    if (!scryfall.isScryfallId(scryfallId)) {
        throw httpError(400, 'A valid Scryfall printing ID is required.');
    }

    const printing = await scryfall.getPrinting(scryfallId);

    if (!printing.finishes?.includes(finish)) {
        throw httpError(400, 'The selected finish is not available for this printing.');
    }

    return { ...scryfall.toCardData(printing), finish, quantity };
}

// Filters out names like "Forest // Forest" (cards whose two faces are the same).
function hasDistinctFaces(name) {
    const faces = name.split(' // ');

    return (
        faces.length !== 2 ||
        faces[0].trim().toLowerCase() !== faces[1].trim().toLowerCase()
    );
}


module.exports = router;
