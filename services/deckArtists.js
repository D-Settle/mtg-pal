// Commander artists for deck art thumbnails. Scryfall requires crediting the
// artist wherever only the art crop is shown (deck tiles), and decks saved
// before artists were stored don't have them yet.

const scryfall = require('./scryfall');

// Fills in the artist of commanders saved before artists were stored, so
// the decks page can credit the art crops it shows. One Scryfall lookup for
// all of them (per 75); if it fails, the page just shows no credit this time.
async function addMissingArtists(decks) {
    const missing = decks.flatMap(deck =>
        deck.commanders.filter(commander => !commander.artist)
    );

    if (missing.length === 0) {
        return;
    }

    try {
        const ids = [...new Set(missing.map(entry => entry.scryfallId))];
        const printings = [];

        // Scryfall's collection lookup takes 75 cards per request.
        for (let start = 0; start < ids.length; start += 75) {
            printings.push(...await scryfall.getCollection(ids.slice(start, start + 75)));
        }

        const artists = new Map(printings.map(printing =>
            [printing.id, scryfall.toCardData(printing).artist]
        ));

        for (const entry of missing) {
            entry.artist = artists.get(entry.scryfallId) || '';
        }

        // Only the artist changed, so don't bump the decks' "last updated" order.
        await Promise.all(decks
            .filter(deck => deck.isModified())
            .map(deck => deck.save({ timestamps: false })));
    } catch (error) {
        console.error('Could not load commander artists:', error.message);
    }
}

module.exports = { addMissingArtists };
