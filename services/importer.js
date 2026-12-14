// Reads card lists exported from other sites (Moxfield, Archidekt, Arena,
// MTGO, ManaBox, Deckbox, ...) and finds each card's printing on Scryfall.
//
// Two kinds of input are understood:
//
//   Text, one card per line:
//       1 Lightning Bolt (2X2) 117 *F*
//       1x Sol Ring (c21) 263 [Ramp]
//       Lightning Bolt
//     with optional section headings ("Commander", "Deck", "Sideboard",
//     "Maybeboard", ...), "SB:" prefixes, *F* / *E* finish markers,
//     *CMDR* markers, and Archidekt categories like [Commander{top}].
//
//   CSV with a header row, e.g. Moxfield's
//       "Count","Tradelist Count","Name","Edition",...,"Foil",...,"Collector Number"
//     Columns are matched by name, so most collection exports work.

const scryfall = require('./scryfall');
const { parseCondition } = require('./conditions');

// Lists longer than this are rejected rather than tying up the server.
const MAX_LINES = 10000;

// Scryfall's /cards/collection takes at most 75 identifiers per request.
// Its rate limit is handled in services/scryfall.js.
const BATCH_SIZE = 75;

// Names the batch lookup can't find (e.g. flavor names like "Post's Citadel"
// for Bolas's Citadel) are looked up one at a time. Scryfall allows 2 of
// these a second (services/scryfall.js spaces them), so the cap keeps a list
// full of typos from taking more than about 20 seconds.
const MAX_NAMED_LOOKUPS = 40;

// Where a card in a list goes. "skip" is for maybeboards, tokens, etc.
const SECTION_NAMES = {
    commander: 'commander',
    commanders: 'commander',
    companion: 'sideboard',
    companions: 'sideboard',
    deck: 'mainboard',
    main: 'mainboard',
    maindeck: 'mainboard',
    mainboard: 'mainboard',
    sideboard: 'sideboard',
    side: 'sideboard',
    sb: 'sideboard',
    maybeboard: 'skip',
    maybe: 'skip',
    considering: 'skip',
    token: 'skip',
    tokens: 'skip',
    attractions: 'skip',
    stickers: 'skip',
    about: 'about'
};

// CSV header names (lowercased, letters and digits only) for each field.
const CSV_COLUMNS = {
    quantity: ['count', 'quantity', 'qty', 'amount'],
    name: ['name', 'cardname', 'card'],
    setCode: ['setcode', 'editioncode', 'set', 'edition'],
    collectorNumber: ['collectornumber', 'cardnumber', 'number', 'collectorno', 'cn'],
    scryfallId: ['scryfallid'],
    finish: ['finish', 'foil', 'printing'],
    condition: ['condition', 'cardcondition', 'cond'],
    section: ['board', 'section', 'category', 'categories']
};

const SET_CODE_PATTERN = /^[a-z0-9]{2,6}$/i;


// PARSING

// Turns pasted or uploaded text into card entries:
//   { line, quantity, name, setCode, collectorNumber, scryfallId, finish,
//     condition (CSV only), section }
// Lines that can't be read are returned in `unreadable`.
function parseList(text) {
    const lines = String(text || '')
        .replace(/^﻿/, '')
        .split(/\r?\n/);

    if (lines.filter(line => line.trim()).length > MAX_LINES) {
        return { error: `Lists can have at most ${MAX_LINES.toLocaleString()} lines.` };
    }

    const firstLine = lines.find(line => line.trim()) || '';
    const header = parseCsvLine(firstLine).map(normalizeHeader);

    const parsed = header.length > 1 && CSV_COLUMNS.name.some(name => header.includes(name))
        ? parseCsv(lines, header)
        : parseText(lines);

    if (parsed.entries.length === 0 && !parsed.error) {
        parsed.error = 'No cards were found in that list.';
    }

    return parsed;
}

function parseText(lines) {
    const entries = [];
    const unreadable = [];

    // MTGO-style lists have no headings: the deck, a blank line, then the
    // sideboard. Only used when the list has no other section markers.
    const blocks = splitBlocks(lines);
    const hasMarkers = lines.some(line =>
        textSection(line) || /^\s*SB:/i.test(line) || /\[[^\]]*\]\s*$/.test(line)
    );
    const useBlocks = !hasMarkers && blocks.length === 2;

    let section = 'mainboard';
    let sectionHasCards = false;
    let lineIndex = 0;

    for (const rawLine of lines) {
        lineIndex += 1;
        const line = rawLine.trim();

        // A blank line ends Arena's "About" section, and a "Commander"
        // section once it has its card(s): lists often go straight on to
        // the deck without a "Deck" heading.
        if (!line) {
            if (section === 'about' || (section === 'commander' && sectionHasCards)) {
                section = 'mainboard';
            }
            continue;
        }

        const heading = textSection(line);

        if (heading) {
            section = heading;
            sectionHasCards = false;
            continue;
        }

        // Comments, and the "Name ..." line under Arena's "About" heading.
        if (section === 'about' || /^(\/\/|#)/.test(line)) {
            continue;
        }

        const entry = parseTextLine(line);

        if (!entry) {
            unreadable.push(line);
            continue;
        }

        if (!entry.section) {
            entry.section = useBlocks && lineIndex > blocks[0].end ? 'sideboard' : section;
        }

        entries.push(entry);
        sectionHasCards = true;
    }

    return { entries, unreadable, mtgoStyle: useBlocks };
}

// A heading line ("Commander", "Sideboard:", "// Deck", "Creatures (30)")
// returns the section it starts. Other lines return null.
function textSection(line) {
    const trimmed = line.trim();

    if (/^\d/.test(trimmed)) {
        return null;
    }

    const words = trimmed
        .replace(/^\/\/\s*/, '')
        .replace(/\s*\(\d+\)\s*$/, '')
        .replace(/:\s*$/, '')
        .trim()
        .toLowerCase();

    const known = SECTION_NAMES[words.replace(/[\s-]/g, '')];

    if (known) {
        return known;
    }

    // Other headings, like "Creatures (30)" or "Ramp:", group cards in the deck.
    if (/(\(\d+\)|:)\s*$/.test(trimmed) && /^[a-z][a-z \/&'-]*$/i.test(words)) {
        return 'mainboard';
    }

    return null;
}

// "1 Lightning Bolt (2X2) 117 *F*" -> { quantity: 1, name: 'Lightning Bolt',
// setCode: '2x2', collectorNumber: '117', finish: 'foil' }
function parseTextLine(line) {
    let rest = line;
    let section;
    let finish;

    if (/^SB:\s*/i.test(rest)) {
        section = 'sideboard';
        rest = rest.replace(/^SB:\s*/i, '');
    }

    // Tags: ^Have,#37d67a^ (Archidekt) and #tag / #!tag (Moxfield).
    rest = rest.replace(/\s*\^[^^]*\^/g, '').replace(/\s+#.*$/, '');

    // Markers: *F* foil, *E* etched, *CMDR* commander. Others are ignored.
    rest = rest.replace(/\s*\*([^*\s]+)\*/g, (match, marker) => {
        const upper = marker.toUpperCase();

        if (upper === 'F' || upper === 'FOIL') finish = 'foil';
        if (upper === 'E' || upper === 'ETCHED') finish = 'etched';
        if (upper === 'CMDR' || upper === 'COMMANDER') section = 'commander';

        return '';
    }).trim();

    const quantityMatch = rest.match(/^(\d+)\s*x?\s+/i);
    const quantity = quantityMatch ? Number(quantityMatch[1]) : 1;

    if (quantityMatch) {
        rest = rest.slice(quantityMatch[0].length);
    }

    // Archidekt categories at the end: [Commander{top}], [Ramp,Removal],
    // [Maybeboard{noDeck}]. An uppercase code in brackets is a set instead.
    let bracketSet;
    const bracketMatch = rest.match(/\s*\[([^\]]*)\]\s*$/);

    if (bracketMatch) {
        rest = rest.slice(0, bracketMatch.index);
        const inside = bracketMatch[1].trim();

        if (/^[A-Z0-9]{2,6}$/.test(inside)) {
            bracketSet = inside;
        } else {
            section = categorySection(inside) || section;
        }
    }

    // (SET) 123 at the end of the line.
    let setCode = bracketSet;
    let collectorNumber;
    const setMatch = rest.match(/\s+\(([^()]+)\)(?:\s+(\S+))?\s*$/);

    if (setMatch && SET_CODE_PATTERN.test(setMatch[1].trim())) {
        setCode = setMatch[1].trim();
        collectorNumber = setMatch[2];
        rest = rest.slice(0, setMatch.index);
    }

    const name = rest.trim();

    if (!name || quantity < 1) {
        return null;
    }

    return {
        line,
        quantity,
        name,
        setCode: setCode?.toLowerCase(),
        collectorNumber,
        finish,
        section
    };
}

// The section an Archidekt category list puts a card in, if any.
function categorySection(categories) {
    const names = categories.split(',').map(name => name.trim());

    if (names.some(name => /\{noDeck\}/i.test(name))) {
        return 'skip';
    }

    for (const name of names) {
        const section = SECTION_NAMES[name.replace(/\{[^}]*\}/g, '').replace(/\s/g, '').toLowerCase()];

        if (section && section !== 'about') {
            return section;
        }
    }

    return null;
}

// Groups of non-blank lines separated by blank lines, as { start, end }
// line numbers (1-based, inclusive).
function splitBlocks(lines) {
    const blocks = [];
    let current = null;

    lines.forEach((line, index) => {
        if (line.trim()) {
            current = current || { start: index + 1 };
            current.end = index + 1;
        } else if (current) {
            blocks.push(current);
            current = null;
        }
    });

    if (current) {
        blocks.push(current);
    }

    return blocks;
}

function parseCsv(lines, header) {
    const entries = [];
    const unreadable = [];

    const column = field =>
        CSV_COLUMNS[field]
            .map(name => header.indexOf(name))
            .find(index => index !== -1);

    const columns = Object.fromEntries(
        Object.keys(CSV_COLUMNS).map(field => [field, column(field)])
    );

    const rows = parseCsvRows(lines.slice(lines.findIndex(line => line.trim()) + 1).join('\n'));

    for (const row of rows) {
        if (row.every(cell => !cell.trim())) {
            continue;
        }

        const value = field =>
            columns[field] === undefined ? '' : (row[columns[field]] || '').trim();

        const name = value('name');
        const quantityText = value('quantity');
        const quantity = quantityText === '' ? 1 : Number(quantityText);
        const line = row.join(',');

        if (!name || !Number.isInteger(quantity) || quantity < 0) {
            unreadable.push(line);
            continue;
        }

        if (quantity === 0) {
            continue;
        }

        // Some exports put the set's full name in "Set"/"Edition"; only
        // short codes are usable.
        const setCode = value('setCode');
        const scryfallId = value('scryfallId');

        entries.push({
            line,
            quantity,
            name,
            setCode: SET_CODE_PATTERN.test(setCode) ? setCode.toLowerCase() : undefined,
            collectorNumber: value('collectorNumber') || undefined,
            scryfallId: scryfall.isScryfallId(scryfallId) ? scryfallId.toLowerCase() : undefined,
            finish: csvFinish(value('finish')),
            condition: parseCondition(value('condition')) || undefined,
            section: categorySection(value('section')) || 'mainboard'
        });
    }

    return { entries, unreadable };
}

// "foil", "Foil", "true", "etched", "Normal", "" -> foil / etched / undefined
function csvFinish(value) {
    if (/etched/i.test(value)) return 'etched';
    if (/^(non-?foil|normal|false|no|0)?$/i.test(value)) return undefined;
    if (/foil|^(true|yes|1)$/i.test(value)) return 'foil';
    return undefined;
}

const normalizeHeader = cell => cell.toLowerCase().replace(/[^a-z0-9]/g, '');

const parseCsvLine = line => parseCsvRows(line)[0] || [];

// Splits CSV text into rows of cells, handling quoted cells with commas,
// doubled quotes, and line breaks.
function parseCsvRows(text) {
    const rows = [];
    let row = [];
    let cell = '';
    let quoted = false;

    for (let i = 0; i < text.length; i += 1) {
        const char = text[i];

        if (quoted) {
            if (char === '"' && text[i + 1] === '"') {
                cell += '"';
                i += 1;
            } else if (char === '"') {
                quoted = false;
            } else {
                cell += char;
            }
        } else if (char === '"') {
            quoted = true;
        } else if (char === ',') {
            row.push(cell);
            cell = '';
        } else if (char === '\n' || char === '\r') {
            if (char === '\r' && text[i + 1] === '\n') {
                i += 1;
            }
            row.push(cell);
            rows.push(row);
            row = [];
            cell = '';
        } else {
            cell += char;
        }
    }

    if (cell || row.length) {
        row.push(cell);
        rows.push(row);
    }

    return rows;
}


// FINDING PRINTINGS

// Looks up every entry on Scryfall and adds `printing` (the Scryfall card)
// and `finish` to the ones that were found. The most exact identifier is
// tried first: Scryfall ID, then set + collector number, then name + set,
// then just the name (which gives Scryfall's default printing).
async function findPrintings(entries) {
    const strategies = [
        entry => entry.scryfallId && { id: entry.scryfallId },
        entry => entry.setCode && entry.collectorNumber &&
            { set: entry.setCode, collector_number: entry.collectorNumber },
        entry => entry.setCode && { name: frontName(entry.name), set: entry.setCode },
        entry => ({ name: frontName(entry.name) })
    ];

    for (const strategy of strategies) {
        const pending = entries
            .filter(entry => !entry.printing)
            .map(entry => ({ entry, identifier: strategy(entry) }))
            .filter(({ identifier }) => identifier);

        // Several entries can share one identifier (e.g. Forest x 5 lines).
        const unique = new Map();

        for (const { identifier } of pending) {
            unique.set(identifierKey(identifier), identifier);
        }

        const identifiers = [...unique.values()];

        for (let start = 0; start < identifiers.length; start += BATCH_SIZE) {
            const batch = identifiers.slice(start, start + BATCH_SIZE);
            const found = await scryfall.getCards(batch);

            for (const { entry, identifier } of pending) {
                if (entry.printing || !batch.includes(unique.get(identifierKey(identifier)))) {
                    continue;
                }

                // A set + number from a typo or an old export can point at a
                // different card, so the name has to match too.
                entry.printing = found.find(card =>
                    matches(card, identifier) &&
                    (identifier.id || hasName(card, entry.name))
                );
            }
        }
    }

    await findByNamedLookup(entries.filter(entry => !entry.printing));

    for (const entry of entries) {
        if (!entry.printing) {
            continue;
        }

        const { printing } = entry;
        const finish = chooseFinish(printing, entry.finish);
        const notes = [];

        const differentPrinting =
            (entry.setCode && simplify(printing.set) !== entry.setCode) ||
            (entry.collectorNumber && simplify(printing.collector_number) !== simplify(entry.collectorNumber));

        if (differentPrinting) {
            notes.push(
                `couldn't find that printing, so ${printing.set_name} ` +
                `(${printing.set.toUpperCase()}) #${printing.collector_number} was used`
            );
        }

        if (entry.finish && finish !== entry.finish) {
            notes.push(`added as ${finish}: that printing has no ${entry.finish} version`);
        }

        entry.note = notes.join('; ') || undefined;
        entry.finish = finish;
    }

    return entries;
}

// Looks up names the batch lookup couldn't find with Scryfall's exact name
// search, which also knows flavor names: "Post's Citadel" is the Secret Lair
// printing of Bolas's Citadel, "Zombie Thor" is God-Eternal Bontu. Tries the
// list's set first when it gave one.
async function findByNamedLookup(entries) {
    const byName = new Map();

    for (const entry of entries) {
        const key = simplify(entry.name);
        byName.set(key, [...(byName.get(key) || []), entry]);
    }

    let lookups = 0;

    const lookUp = async (name, setCode) => {
        if (lookups >= MAX_NAMED_LOOKUPS) {
            return null;
        }

        lookups += 1;

        try {
            return await scryfall.getCardByName(name, setCode);
        } catch (error) {
            // 404: no card by that name (in that set).
            return null;
        }
    };

    for (const group of byName.values()) {
        const { name, setCode } = group[0];
        const printing =
            (setCode && await lookUp(name, setCode)) || await lookUp(name);

        if (printing) {
            group.forEach(entry => { entry.printing = printing; });
        }
    }
}

// "Delver of Secrets // Insectile Aberration" -> "Delver of Secrets".
// Scryfall's collection lookup only matches the first face's name.
const frontName = name => name.split(/\s*\/\/?\s*/)[0].trim();

const identifierKey = identifier =>
    JSON.stringify(Object.entries(identifier).map(([key, value]) => [key, simplify(value)]));

// Lowercase without accents, so "Jotun Grunt" matches "Jötun Grunt".
const simplify = text =>
    String(text).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

function matches(card, identifier) {
    if (identifier.id) {
        return card.id === identifier.id;
    }

    if (identifier.set && simplify(card.set) !== simplify(identifier.set)) {
        return false;
    }

    if (identifier.collector_number) {
        return simplify(card.collector_number) === simplify(identifier.collector_number);
    }

    return hasName(card, identifier.name);
}

// Whether a list's card name is this card: its full name, front face, or
// flavor name (the name printed on crossover cards like "Post's Citadel").
function hasName(card, name) {
    const names = [
        card.name,
        card.name.split(' // ')[0],
        card.card_faces?.[0]?.name,
        card.flavor_name,
        card.card_faces?.[0]?.flavor_name
    ]
        .filter(Boolean)
        .map(simplify);

    return names.includes(simplify(name)) || names.includes(simplify(frontName(name)));
}

// The requested finish if the printing has it, otherwise nonfoil if
// available, otherwise whatever the printing comes in.
function chooseFinish(printing, wanted) {
    const finishes = printing.finishes || ['nonfoil'];

    if (wanted && finishes.includes(wanted)) {
        return wanted;
    }

    return finishes.includes('nonfoil') ? 'nonfoil' : finishes[0];
}


// SUMMARY

// Lines the user should look at after an import: ones that couldn't be read,
// cards Scryfall doesn't know, and cards added with a different printing or
// finish (unless the card was left out, marked with `skipped`).
function listProblems(parsed, entries) {
    return [
        ...parsed.unreadable.map(line => `${line} — couldn't read this line`),
        ...entries
            .filter(entry => !entry.printing)
            .map(entry => `${entry.line} — card not found`),
        ...entries
            .filter(entry => entry.note && !entry.skipped)
            .map(entry => `${entry.line} — ${entry.note}`)
    ];
}

// Saves the problems to show on the next page (views/partials/flash.ejs),
// shortened so a messy list doesn't bloat the session. connect-flash
// can't store an empty list, so nothing is saved when there are none.
function flashProblems(req, problems, limit = 40) {
    if (problems.length === 0) {
        return;
    }

    req.flash('importProblems', problems.length <= limit
        ? problems
        : [...problems.slice(0, limit), `...and ${problems.length - limit} more.`]);
}

// Total number of cards (counting quantities) in a list of entries.
const countCards = entries =>
    entries.reduce((total, entry) => total + entry.quantity, 0);


module.exports = {
    parseList,
    findPrintings,
    listProblems,
    flashProblems,
    countCards
};
