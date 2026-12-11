// Commander deck-building rules. These functions only look at card data
// (as saved on a deck), so they can be used by routes, the Deck model, and tests.
//
// - A commander is a legendary creature (including cards like Grist that are
//   creatures outside the battlefield), or a card that says it
//   "can be your commander".
// - Two commanders are allowed when they pair up: matching Partner abilities,
//   Choose a Background + a Background, or Doctor's companion + a Time Lord Doctor.
// - The deck's color identity is the combined color identity of its commanders,
//   and every other card must fit inside it.
// - 100 cards including the commander(s), plus a sideboard of up to 15.
// - Singleton: one copy of each card across the commanders, deck, and
//   sideboard, except basic lands and cards that say otherwise
//   (e.g. "A deck can have any number of cards named Hare Apparent").

const DECK_SIZE = 100;
const SIDEBOARD_SIZE = 15;
const MAX_COMMANDERS = 2;

const COLOR_ORDER = ['W', 'U', 'B', 'R', 'G'];

const NUMBER_WORDS = {
    one: 1, two: 2, three: 3, four: 4, five: 5,
    six: 6, seven: 7, eight: 8, nine: 9, ten: 10
};

// Deck sections, in display order. A card goes in the first one its type
// line matches (so an Artifact Creature is listed with Creatures).
const CATEGORIES = [
    'Creature',
    'Planeswalker',
    'Battle',
    'Instant',
    'Sorcery',
    'Artifact',
    'Enchantment',
    'Land'
];


// CARD TEXT HELPERS

// Double-faced cards are judged by their front face ("Front // Back").
const frontTypeLine = card => (card.typeLine || '').split(' // ')[0];
const frontName = card => (card.name || '').split(' // ')[0];

// The first match of `pattern` against any line of the card's rules text.
function matchLine(card, pattern) {
    for (const line of (card.oracleText || '').split('\n')) {
        const match = line.trim().match(pattern);

        if (match) {
            return match;
        }
    }

    return null;
}

const sameText = (a, b) =>
    (a || '').trim().toLowerCase() === (b || '').trim().toLowerCase();

const sumQuantity = entries =>
    entries.reduce((total, entry) => total + (entry.quantity || 1), 0);


// COMMANDERS

function isLegendaryCreature(card) {
    const typeLine = frontTypeLine(card);

    return /\bLegendary\b/.test(typeLine) && /\bCreature\b/.test(typeLine);
}

function isBackground(card) {
    const typeLine = frontTypeLine(card);

    return /\bLegendary\b/.test(typeLine) && /\bBackground\b/.test(typeLine);
}

function isTimeLordDoctor(card) {
    return isLegendaryCreature(card) && /\bTime Lord Doctor\b/.test(frontTypeLine(card));
}

// Legendary cards that are creatures everywhere except the battlefield,
// such as Grist, the Hunger Tide ("As long as Grist isn't on the
// battlefield, it's a 1/1 Insect creature..."), are creatures in the
// command zone, so they can be commanders too.
function isCreatureOffBattlefield(card) {
    return (
        /\bLegendary\b/.test(frontTypeLine(card)) &&
        Boolean(matchLine(card, /isn['’]t on the battlefield, it['’]s an? [^.]*\bcreature\b/i))
    );
}

// Whether a card can be a commander on its own.
function canBeCommander(card) {
    return (
        isLegendaryCreature(card) ||
        isCreatureOffBattlefield(card) ||
        Boolean(matchLine(card, /can be your commander/i))
    );
}

// The card's Partner ability, if any:
//   { type: 'with', name }   "Partner with Alphinaud Leveilleur"
//   { type: 'group', group } "Partner—Survivors", "Friends forever"
//   { type: 'plain' }        "Partner"
function partnerAbility(card) {
    const partnerWith = matchLine(card, /^Partner with ([^(]+?)\s*(?:\(|$)/);

    if (partnerWith) {
        return { type: 'with', name: partnerWith[1] };
    }

    const partnerGroup = matchLine(card, /^Partner—([^(]+?)\s*(?:\(|$)/);

    if (partnerGroup) {
        return { type: 'group', group: partnerGroup[1] };
    }

    // Older wording of "Partner—Friends forever".
    if (matchLine(card, /^Friends forever\b/)) {
        return { type: 'group', group: 'Friends forever' };
    }

    if (matchLine(card, /^Partner\s*(?:\(|$)/)) {
        return { type: 'plain' };
    }

    return null;
}

const choosesBackground = card => Boolean(matchLine(card, /^Choose a Background\b/i));
const isDoctorsCompanion = card => Boolean(matchLine(card, /^Doctor['’]s companion\b/i));

// Whether two cards can be commanders together.
function canPair(a, b) {
    const partnerA = partnerAbility(a);
    const partnerB = partnerAbility(b);

    if (partnerA && partnerB) {
        if (partnerA.type === 'with' || partnerB.type === 'with') {
            return (
                partnerA.type === 'with' &&
                partnerB.type === 'with' &&
                sameText(partnerA.name, frontName(b)) &&
                sameText(partnerB.name, frontName(a))
            );
        }

        return partnerA.type === partnerB.type && sameText(partnerA.group, partnerB.group);
    }

    return (
        (choosesBackground(a) && isBackground(b)) ||
        (choosesBackground(b) && isBackground(a)) ||
        (isDoctorsCompanion(a) && isTimeLordDoctor(b)) ||
        (isDoctorsCompanion(b) && isTimeLordDoctor(a))
    );
}

const PAIRING_HELP =
    'Two commanders need matching Partner abilities, Choose a Background ' +
    'with a Background, or Doctor\'s companion with a Time Lord Doctor.';

// Problems with a deck's commander(s), as messages.
function commanderProblems(commanders) {
    if (commanders.length === 0) {
        return ['Choose a commander.'];
    }

    if (commanders.length > MAX_COMMANDERS) {
        return [`A deck can have at most ${MAX_COMMANDERS} commanders.`];
    }

    const [first, second] = commanders;

    if (!second) {
        if (canBeCommander(first)) {
            return [];
        }

        return [
            isBackground(first)
                ? `${first.name} is a Background, so it needs a commander with Choose a Background.`
                : `${first.name} can't be a commander.`
        ];
    }

    const problems = commanders
        .filter(card => !canBeCommander(card) && !isBackground(card))
        .map(card => `${card.name} can't be a commander.`);

    if (!canPair(first, second)) {
        problems.push(`${first.name} and ${second.name} can't be commanders together. ${PAIRING_HELP}`);
    }

    return problems;
}


// COLOR IDENTITY

// The combined color identity of the deck's commanders, in WUBRG order.
function deckColorIdentity(deck) {
    const colors = new Set(deck.commanders.flatMap(card => card.colorIdentity || []));

    return COLOR_ORDER.filter(color => colors.has(color));
}

function fitsColorIdentity(card, identity) {
    return (card.colorIdentity || []).every(color => identity.includes(color));
}

const formatIdentity = identity =>
    identity.length ? identity.join('') : 'colorless';


// COPY LIMITS

// How many copies of a card a deck may contain.
function copyLimit(card) {
    if (/\bBasic\b/.test(frontTypeLine(card))) {
        return Infinity;
    }

    const match = matchLine(card, /^A deck can have (any number of|up to (\w+)) cards named/i);

    if (!match) {
        return 1;
    }

    if (!match[2]) {
        return Infinity;
    }

    return NUMBER_WORDS[match[2].toLowerCase()] || Number(match[2]) || 1;
}

// Copies of a card (any printing) across commanders, deck, and sideboard.
function copiesInDeck(deck, oracleId) {
    return sumQuantity(
        [...deck.commanders, ...deck.mainboard, ...deck.sideboard]
            .filter(entry => entry.oracleId === oracleId)
    );
}

function tooManyCopiesMessage(card, limit) {
    return limit === 1
        ? `${card.name} is already in this deck. Commander decks can only have one copy of each card (other than basic lands).`
        : `A deck can have at most ${limit} copies of ${card.name}.`;
}


// DECK SIZE

function deckCounts(deck) {
    const commanders = deck.commanders.length;
    const mainboard = sumQuantity(deck.mainboard);

    return {
        commanders,
        mainboard,
        sideboard: sumQuantity(deck.sideboard),
        total: commanders + mainboard
    };
}

const deckFullMessage = () =>
    `The deck is full (${DECK_SIZE} cards including commanders).`;


// CHECKS BEFORE CHANGING A DECK
// Each returns an error message, or null if the change is allowed.

// Adding `quantity` copies of a card to the deck ('mainboard') or 'sideboard'.
function checkAddCard(deck, card, board, quantity = 1) {
    if (deck.commanders.length === 0) {
        return 'Choose a commander before adding other cards.';
    }

    const identity = deckColorIdentity(deck);

    if (!fitsColorIdentity(card, identity)) {
        return `${card.name} is outside your commander's color identity (${formatIdentity(identity)}).`;
    }

    const limit = copyLimit(card);

    if (copiesInDeck(deck, card.oracleId) + quantity > limit) {
        return tooManyCopiesMessage(card, limit);
    }

    return checkRoom(deck, board, quantity);
}

// Whether `board` has room for `quantity` more cards.
function checkRoom(deck, board, quantity = 1) {
    const counts = deckCounts(deck);

    if (board === 'sideboard') {
        return counts.sideboard + quantity > SIDEBOARD_SIZE
            ? `The sideboard is full (${SIDEBOARD_SIZE} cards).`
            : null;
    }

    return counts.total + quantity > DECK_SIZE ? deckFullMessage() : null;
}

// Making a card one of the deck's commanders.
function checkAddCommander(deck, card) {
    if (deck.commanders.length >= MAX_COMMANDERS) {
        return `This deck already has ${MAX_COMMANDERS} commanders. Remove one first.`;
    }

    if (copiesInDeck(deck, card.oracleId) > 0) {
        return `${card.name} is already in this deck. Remove it from the deck first to make it a commander.`;
    }

    const [first] = deck.commanders;

    if (!first) {
        if (canBeCommander(card)) {
            return null;
        }

        return isBackground(card)
            ? `${card.name} is a Background. Choose a commander with Choose a Background first, then add it as a second commander.`
            : `${card.name} can't be a commander. Commanders must be legendary creatures or say they can be your commander.`;
    }

    if (!canBeCommander(card) && !isBackground(card)) {
        return `${card.name} can't be a commander.`;
    }

    if (!canPair(first, card)) {
        return `${first.name} and ${card.name} can't be commanders together. ${PAIRING_HELP}`;
    }

    return checkRoom(deck, 'mainboard');
}


// FULL DECK CHECK

// Checks a whole deck. Problems can appear after changes that were each
// allowed, e.g. switching to a commander with fewer colors.
//
// Returns {
//   problems: [{ message, entryId? }],  entryId marks a card in the deck/sideboard
//   counts, identity, isComplete (exactly 100 cards), isLegal (complete, no problems)
// }
function validateDeck(deck) {
    const problems = commanderProblems(deck.commanders).map(message => ({ message }));
    const identity = deckColorIdentity(deck);
    const counts = deckCounts(deck);
    const entries = [...deck.mainboard, ...deck.sideboard];

    if (deck.commanders.length > 0) {
        for (const entry of entries) {
            if (!fitsColorIdentity(entry, identity)) {
                problems.push({
                    entryId: String(entry._id),
                    message: `${entry.name} is outside your commander's color identity (${formatIdentity(identity)}).`
                });
            }
        }
    }

    // Groups every copy of each card to check copy limits.
    const byCard = new Map();

    for (const entry of [...deck.commanders, ...entries]) {
        byCard.set(entry.oracleId, [...(byCard.get(entry.oracleId) || []), entry]);
    }

    for (const copies of byCard.values()) {
        const limit = copyLimit(copies[0]);

        if (sumQuantity(copies) > limit) {
            for (const entry of copies.filter(copy => entries.includes(copy))) {
                problems.push({
                    entryId: String(entry._id),
                    message: tooManyCopiesMessage(entry, limit)
                });
            }
        }
    }

    if (counts.total > DECK_SIZE) {
        problems.push({ message: `The deck has ${counts.total} cards; the limit is ${DECK_SIZE}.` });
    }

    if (counts.sideboard > SIDEBOARD_SIZE) {
        problems.push({ message: `The sideboard has ${counts.sideboard} cards; the limit is ${SIDEBOARD_SIZE}.` });
    }

    const isComplete = counts.total === DECK_SIZE;

    return {
        problems,
        counts,
        identity,
        isComplete,
        isLegal: isComplete && problems.length === 0
    };
}


// DISPLAY HELPERS

// The section a card is listed under in the deck list.
function cardCategory(card) {
    const typeLine = frontTypeLine(card);

    return CATEGORIES.find(category => new RegExp(`\\b${category}\\b`).test(typeLine)) || 'Other';
}

// Groups deck entries by category, sorted by mana value then name.
function groupByCategory(entries) {
    const sorted = [...entries].sort((a, b) =>
        (a.manaValue || 0) - (b.manaValue || 0) || a.name.localeCompare(b.name)
    );

    return [...CATEGORIES, 'Other']
        .map(category => {
            const cards = sorted.filter(entry => cardCategory(entry) === category);

            return { category, cards, count: sumQuantity(cards) };
        })
        .filter(group => group.cards.length > 0);
}


module.exports = {
    DECK_SIZE,
    SIDEBOARD_SIZE,
    MAX_COMMANDERS,
    canBeCommander,
    isBackground,
    canPair,
    copyLimit,
    deckColorIdentity,
    deckCounts,
    checkAddCard,
    checkRoom,
    checkAddCommander,
    validateDeck,
    groupByCategory
};
