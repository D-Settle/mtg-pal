// Retrieves card prices from TCGplayer (via Scryfall) and Card Kingdom.
//
// TCGplayer: Scryfall includes TCGplayer market prices on every printing
// (prices.usd, prices.usd_foil, prices.usd_etched), refreshed once per day.
// TCGplayer's own API is closed to new developers, so Scryfall is the source.
//
// Card Kingdom: Card Kingdom publishes a public price list keyed by Scryfall ID.
// The file is large (~70 MB), so it is streamed and parsed row by row, reduced
// to a small lookup map, and cached in memory.

const scryfall = require('./scryfall');
const { httpError } = require('../utils');

const TCGPLAYER_PRICE_FIELDS = {
    nonfoil: 'usd',
    foil: 'usd_foil',
    etched: 'usd_etched'
};

// Scryfall price data per printing: scryfallId -> { data, fetchedAt }.
// Scryfall only updates prices once a day, so a short cache avoids
// re-requesting every card each time the collection page loads.
const SCRYFALL_CACHE_TTL_MS = 60 * 60 * 1000;
const scryfallPriceCache = new Map();

// Scryfall's /cards/collection endpoint accepts up to 75 IDs per request
// and is limited to 2 requests per second.
const SCRYFALL_BATCH_SIZE = 75;
const SCRYFALL_REQUEST_DELAY_MS = 500;

const CARD_KINGDOM_PRICELIST_URL =
    'https://api.cardkingdom.com/api/v2/pricelist';

const CARD_KINGDOM_BASE_URL =
    'https://www.cardkingdom.com/';

// How long a downloaded Card Kingdom price list is considered fresh,
// and how long to wait before retrying after a failed download.
const CARD_KINGDOM_CACHE_TTL_MS = 12 * 60 * 60 * 1000;
const CARD_KINGDOM_RETRY_MS = 15 * 60 * 1000;

// Map of `${scryfallId}|${finish}` -> { price, url, inStock, variation }
let cardKingdomPrices = null;
let cardKingdomLoadedAt = 0;
let cardKingdomFailedAt = 0;
let cardKingdomLoading = null;


// Returns TCGplayer and Card Kingdom prices for one printing and finish.
async function getCardPrices(scryfallId, finish) {
    const [printings] = await Promise.all([
        getScryfallPriceData([scryfallId]),
        ensureCardKingdomPrices()
    ]);

    const printing = printings.get(scryfallId);

    if (!printing) {
        throw httpError(404, 'That printing was not found on Scryfall.');
    }

    return formatPrices(scryfallId, finish, printing);
}


// Returns prices for many collection cards at once, keyed by each card's id.
// cards: [{ id, scryfallId, finish }]
async function getPricesForCards(cards) {
    const scryfallIds = [
        ...new Set(cards.map(card => card.scryfallId).filter(Boolean))
    ];

    const [printings] = await Promise.all([
        getScryfallPriceData(scryfallIds),
        ensureCardKingdomPrices()
    ]);

    const results = {};

    for (const card of cards) {
        if (card.scryfallId) {
            results[card.id] = formatPrices(
                card.scryfallId,
                card.finish,
                printings.get(card.scryfallId) || {}
            );
        }
    }

    return results;
}


function formatPrices(scryfallId, finish, printing) {
    const cardKingdom =
        cardKingdomPrices?.get(`${scryfallId}|${finish}`);

    return {
        scryfallId,
        finish,

        tcgplayer: {
            price: parsePrice(
                printing.prices?.[TCGPLAYER_PRICE_FIELDS[finish]]
            ),
            url: printing.purchase_uris?.tcgplayer || null
        },

        cardKingdom: cardKingdom
            ? {
                price: cardKingdom.price,
                url: cardKingdom.url,
                inStock: cardKingdom.inStock
            }
            : {
                price: null,
                // Falls back to Scryfall's Card Kingdom search link.
                url: printing.purchase_uris?.cardkingdom || null,
                inStock: false
            }
    };
}


// Loads Scryfall price data for the given printings, using the cache where
// possible and as few requests as possible otherwise.
// Returns a Map of scryfallId -> { prices, purchase_uris }.
async function getScryfallPriceData(scryfallIds) {
    const results = new Map();
    const missing = [];

    for (const scryfallId of scryfallIds) {
        const cached = scryfallPriceCache.get(scryfallId);

        if (cached && Date.now() - cached.fetchedAt < SCRYFALL_CACHE_TTL_MS) {
            results.set(scryfallId, cached.data);
        } else {
            missing.push(scryfallId);
        }
    }

    for (let i = 0; i < missing.length; i += SCRYFALL_BATCH_SIZE) {
        if (i > 0) {
            await delay(SCRYFALL_REQUEST_DELAY_MS);
        }

        const printings =
            await scryfall.getCollection(missing.slice(i, i + SCRYFALL_BATCH_SIZE));

        for (const printing of printings) {
            const data = {
                prices: printing.prices || {},
                purchase_uris: printing.purchase_uris || {}
            };

            scryfallPriceCache.set(printing.id, { data, fetchedAt: Date.now() });
            results.set(printing.id, data);
        }
    }

    return results;
}


function delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}


// Makes sure a Card Kingdom price list is available. The first call waits
// for the download; later calls use the cached list and refresh it in the
// background once it is stale.
async function ensureCardKingdomPrices() {
    if (!cardKingdomPrices) {
        await loadCardKingdomPrices();
    } else if (Date.now() - cardKingdomLoadedAt > CARD_KINGDOM_CACHE_TTL_MS) {
        loadCardKingdomPrices();
    }
}


// Downloads the Card Kingdom price list. Concurrent callers share one download,
// and failures are logged rather than thrown so prices degrade gracefully.
function loadCardKingdomPrices() {
    if (cardKingdomLoading) {
        return cardKingdomLoading;
    }

    if (Date.now() - cardKingdomFailedAt < CARD_KINGDOM_RETRY_MS) {
        return Promise.resolve();
    }

    cardKingdomLoading = (async () => {
        try {
            const startedAt = Date.now();
            const prices = await downloadCardKingdomPrices();

            cardKingdomPrices = prices;
            cardKingdomLoadedAt = Date.now();

            console.log(
                `Loaded ${prices.size} Card Kingdom prices ` +
                `in ${Date.now() - startedAt}ms`
            );
        } catch (error) {
            cardKingdomFailedAt = Date.now();
            console.error('Unable to load Card Kingdom prices:', error);
        } finally {
            cardKingdomLoading = null;
        }
    })();

    return cardKingdomLoading;
}


async function downloadCardKingdomPrices() {
    const response = await fetch(CARD_KINGDOM_PRICELIST_URL, {
        headers: {
            'User-Agent': 'mtg-pal/1.0',
            'Accept': 'application/json'
        }
    });

    if (!response.ok || !response.body) {
        throw new Error(
            `Card Kingdom price list request failed (${response.status}).`
        );
    }

    const prices = new Map();

    await streamJsonArrayRows(response.body, row => {
        if (!row.scryfall_id) {
            return;
        }

        const finish = getCardKingdomFinish(row);
        const key = `${row.scryfall_id}|${finish}`;
        const existing = prices.get(key);

        // A few rows share a Scryfall ID (e.g. "The List" reprints mapped to
        // the original printing). Prefer the row with no variation, which is
        // the plain printing; otherwise keep the first one listed.
        if (existing && !(existing.variation && !row.variation)) {
            return;
        }

        prices.set(key, {
            price: parsePrice(row.price_retail),
            url: row.url ? CARD_KINGDOM_BASE_URL + row.url : null,
            inStock: Number(row.qty_retail) > 0,
            variation: row.variation || ''
        });
    });

    return prices;
}


function getCardKingdomFinish(row) {
    if (row.is_foil !== 'true') {
        return 'nonfoil';
    }

    return /etched/i.test(row.variation || '') ? 'etched' : 'foil';
}


// Streams a JSON document shaped like { ..., "data": [ {row}, {row}, ... ] }
// and calls onRow with each parsed row object. Only one row is held in memory
// at a time instead of the whole multi-megabyte document.
async function streamJsonArrayRows(body, onRow) {
    const decoder = new TextDecoder();

    // Stack of open containers: '{' or '['.
    const stack = [];
    let inString = false;
    let escaped = false;

    // Text carried over from the previous chunk while a row is incomplete.
    // Characters before `scanned` have already been processed.
    let buffer = '';
    let scanned = 0;
    let rowStart = -1;

    for await (const chunk of body) {
        buffer += decoder.decode(chunk, { stream: true });

        for (let i = scanned; i < buffer.length; i++) {
            const char = buffer[i];

            if (inString) {
                if (escaped) {
                    escaped = false;
                } else if (char === '\\') {
                    escaped = true;
                } else if (char === '"') {
                    inString = false;
                }

                continue;
            }

            if (char === '"') {
                inString = true;
            } else if (char === '{' || char === '[') {
                // A row is an object directly inside the top-level array.
                if (
                    char === '{' &&
                    stack.length === 2 &&
                    stack[1] === '['
                ) {
                    rowStart = i;
                }

                stack.push(char);
            } else if (char === '}' || char === ']') {
                stack.pop();

                if (
                    char === '}' &&
                    rowStart >= 0 &&
                    stack.length === 2
                ) {
                    onRow(JSON.parse(buffer.slice(rowStart, i + 1)));
                    rowStart = -1;
                }
            }
        }

        // Keep only the unfinished row (if any) for the next chunk.
        if (rowStart >= 0) {
            buffer = buffer.slice(rowStart);
            rowStart = 0;
        } else {
            buffer = '';
        }

        scanned = buffer.length;
    }
}


function parsePrice(value) {
    const price = Number.parseFloat(value);

    return Number.isFinite(price) && price > 0 ? price : null;
}


module.exports = {
    getCardPrices,
    getPricesForCards,
    loadCardKingdomPrices
};
