// Requests to the Scryfall API, and conversion of a Scryfall printing
// into the fields stored on a collection card.

const { httpError } = require('../utils');

const SCRYFALL_API = 'https://api.scryfall.com';

const HEADERS = {
    'User-Agent': 'mtg-pal/1.0',
    'Accept': 'application/json'
};

const SCRYFALL_ID_PATTERN =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Whether a value looks like a Scryfall printing ID (a UUID).
const isScryfallId = value => SCRYFALL_ID_PATTERN.test(value || '');

// Words in a type line that are supertypes rather than card types.
const SUPERTYPES = [
    'Basic',
    'Legendary',
    'Snow',
    'World',
    'Ongoing',
    'Elite'
];


// Sends a request to Scryfall and returns the parsed JSON. Scryfall errors
// are rethrown with Scryfall's status code and message.
async function scryfallRequest(path, errorMessage, { method = 'GET', body } = {}) {
    const response = await fetch(`${SCRYFALL_API}${path}`, {
        method,
        headers: body
            ? { ...HEADERS, 'Content-Type': 'application/json' }
            : HEADERS,
        body: body && JSON.stringify(body)
    });

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
        throw httpError(response.status, data.details || errorMessage);
    }

    return data;
}

// One exact printing, by Scryfall ID.
function getPrinting(scryfallId) {
    return scryfallRequest(
        `/cards/${encodeURIComponent(scryfallId)}`,
        'Unable to load that printing.'
    );
}

// The default printing of a card, by exact name.
function getCardByName(name) {
    return scryfallRequest(
        `/cards/named?exact=${encodeURIComponent(name)}`,
        'Unable to find that card.'
    );
}

// Every printing of a card, oldest first.
async function getPrintings(oracleId) {
    const query = encodeURIComponent(`oracleid:${oracleId}`);

    const { data } = await scryfallRequest(
        `/cards/search?unique=prints&order=released&q=${query}`,
        'Unable to load card printings.'
    );

    return data;
}

// Card names that match what the user has typed so far.
async function autocomplete(query) {
    const { data } = await scryfallRequest(
        `/cards/autocomplete?q=${encodeURIComponent(query)}`,
        'Unable to search for cards.'
    );

    return data;
}

// Up to 75 printings in one request. Each identifier is one of
// { id }, { set, collector_number }, { name, set }, or { name }.
// Cards Scryfall can't find are left out.
async function getCards(identifiers) {
    const { data } = await scryfallRequest(
        '/cards/collection',
        'Unable to look up cards.',
        { method: 'POST', body: { identifiers } }
    );

    return data;
}

// Up to 75 printings by Scryfall ID.
function getCollection(scryfallIds) {
    return getCards(scryfallIds.map(id => ({ id })));
}


// The best image URL for a card or one of its faces.
function imageOf(cardOrFace) {
    return (
        cardOrFace?.image_uris?.normal ||
        cardOrFace?.image_uris?.large ||
        ''
    );
}

function hasImage(card) {
    return Boolean(imageOf(card) || card.card_faces?.some(imageOf));
}


// Converts a Scryfall printing into the card fields saved on collection cards
// and deck cards. Each model keeps only the fields its schema defines.
function toCardData(printing) {
    const faces = printing.card_faces || [];

    const words = text =>
        (text || '').trim().split(/\s+/).filter(Boolean);

    // "Legendary Creature — Elf Druid" -> ["Legendary Creature", "Elf Druid"]
    // Reversible cards only have type lines and mana costs on their faces.
    const typeLine =
        printing.type_line ||
        faces.map(face => face.type_line).filter(Boolean).join(' // ');

    const [typesPart, subtypesPart] = typeLine.split(/\s+[—–-]\s+/);

    const typeWords = words(typesPart);

    return {
        name: printing.name,

        scryfallId: printing.id,
        // Reversible cards only list the oracle ID on their faces.
        oracleId: printing.oracle_id || faces[0]?.oracle_id,

        setCode: printing.set,
        setName: printing.set_name,
        collectorNumber: printing.collector_number,

        manaCost: printing.mana_cost ?? faces[0]?.mana_cost ?? '',
        manaValue: printing.cmc ?? faces[0]?.cmc ?? 0,
        typeLine,

        supertypes: typeWords.filter(word => SUPERTYPES.includes(word)),
        cardTypes: typeWords.filter(word => !SUPERTYPES.includes(word)),
        subtypes: words(subtypesPart),

        oracleText:
            printing.oracle_text ||
            faces
                .map(face => face.oracle_text || '')
                .filter(Boolean)
                .join('\n\n'),

        colors: printing.colors || [],
        colorIdentity: printing.color_identity || [],
        legalities: printing.legalities || {},

        rarity: printing.rarity
            ? printing.rarity.charAt(0).toUpperCase() + printing.rarity.slice(1)
            : undefined,

        imageUrl: imageOf(printing) || imageOf(faces[0]),
        backImageUrl: imageOf(faces[1])
    };
}


module.exports = {
    isScryfallId,
    getPrinting,
    getCardByName,
    getPrintings,
    autocomplete,
    getCards,
    getCollection,
    hasImage,
    toCardData
};
