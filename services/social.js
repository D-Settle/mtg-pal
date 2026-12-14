// Likes and follows shared by the deck and profile pages.

const DeckLike = require('../models/deckLike');

// Like counts for a list of decks, as { deckId: count }.
async function likeCounts(decks) {
    if (!decks.length) {
        return {};
    }

    const rows = await DeckLike.aggregate([
        { $match: { deck: { $in: decks.map(deck => deck._id) } } },
        { $group: { _id: '$deck', count: { $sum: 1 } } }
    ]);

    return Object.fromEntries(rows.map(row => [String(row._id), row.count]));
}

// Like and Follow buttons update in place (public/javascripts/social.js)
// and ask for JSON; without JavaScript they're plain forms, so send the
// browser back to the page instead.
function respondToToggle(req, res, json, redirectTo) {
    if (req.accepts(['html', 'json']) === 'json') {
        return res.json(json);
    }

    res.redirect(redirectTo);
}

module.exports = { likeCounts, respondToToggle };
