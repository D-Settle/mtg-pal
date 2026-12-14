// Helpers for showing a card in a modal: image with flip button, rules text,
// legalities, Printing/Finish dropdowns, and store prices. Shared by the
// collection page and the deck builder. Load after shared.js.


// GENERAL HELPERS

const byId = id => document.getElementById(id);

const capitalize = text =>
    text.charAt(0).toUpperCase() + text.slice(1);

function setInputValue(input, value) {
    input.value = value;
    input.defaultValue = value;
}

// "Commander Legends (CMR) #123"
function formatSetLine(card) {
    return [
        card.setName,
        card.setCode && `(${card.setCode.toUpperCase()})`,
        card.collectorNumber && `#${card.collectorNumber}`
    ].filter(Boolean).join(' ');
}

// Converts a card from the Scryfall API into the same shape as a card saved
// in the collection, so every modal can be filled by the same code.
function fromScryfall(card) {
    const faces = card.card_faces || [];

    const imageOf = cardOrFace =>
        cardOrFace?.image_uris?.normal || cardOrFace?.image_uris?.large || '';

    return {
        scryfallId: card.id,
        // Reversible cards keep the oracle ID on their faces.
        oracleId: card.oracle_id || faces[0]?.oracle_id,
        name: card.name || '',
        manaCost: card.mana_cost || faces[0]?.mana_cost || '',
        typeLine: card.type_line || faces[0]?.type_line || '',
        oracleText:
            card.oracle_text ||
            faces.map(face => face.oracle_text || '').filter(Boolean).join('\n\n'),
        setName: card.set_name,
        setCode: card.set,
        collectorNumber: card.collector_number,
        imageUrl: imageOf(card) || imageOf(faces[0]),
        backImageUrl: imageOf(faces[1]),
        legalities: card.legalities || {},
        finishes: card.finishes || []
    };
}


// FORMAT LEGALITIES

const LEGALITY_FORMATS = [
    ['Commander', 'commander'],
    ['Standard', 'standard'],
    ['Pioneer', 'pioneer'],
    ['Modern', 'modern'],
    ['Legacy', 'legacy'],
    ['Vintage', 'vintage'],
    ['Pauper', 'pauper']
];

const LEGALITY_STYLES = {
    legal: ['Legal', 'text-success'],
    not_legal: ['Not Legal', 'text-body-secondary'],
    banned: ['Banned', 'text-danger'],
    restricted: ['Restricted', 'text-warning']
};

// Fills a legality table in two columns of formats.
function fillLegalityTable(tbody, legalities = {}) {
    const rowCount = Math.ceil(LEGALITY_FORMATS.length / 2);
    const rows = [];

    for (let i = 0; i < rowCount; i++) {
        const row = document.createElement('tr');

        row.append(
            ...legalityCells(LEGALITY_FORMATS[i], legalities),
            ...legalityCells(LEGALITY_FORMATS[i + rowCount], legalities)
        );

        rows.push(row);
    }

    tbody.replaceChildren(...rows);
}

// A format name cell and its legality cell (both empty if there's no format).
function legalityCells(format, legalities) {
    const nameCell = document.createElement('td');
    const statusCell = document.createElement('td');

    if (format) {
        const [label, key] = format;
        const value = legalities[key] || 'not_legal';
        const [text, className] =
            LEGALITY_STYLES[value] || [value, 'text-body-secondary'];

        nameCell.textContent = label;
        statusCell.textContent = text;
        statusCell.className = className;
    }

    return [nameCell, statusCell];
}


// CARD PREVIEWS

// Controls a card image and its optional flip button for double-faced cards.
function createCardImage(image, flipButton) {
    let faces = [];
    let showingBack = false;

    flipButton?.addEventListener('click', () => {
        if (faces.length < 2) {
            return;
        }

        showingBack = !showingBack;
        image.src = faces[showingBack ? 1 : 0];
        flipButton.title = showingBack ? 'View front face' : 'View back face';
    });

    return {
        show(card) {
            faces = [card.imageUrl, card.backImageUrl].filter(Boolean);
            showingBack = false;

            if (faces[0]) {
                image.src = faces[0];
            } else {
                image.removeAttribute('src');
            }

            image.alt = card.name || 'Card preview';

            if (flipButton) {
                flipButton.classList.toggle('d-none', faces.length < 2);
                flipButton.title = 'View back face';
            }
        }
    };
}

// Fills a modal's card preview. `view` holds that modal's elements; the set
// line and legalities are skipped in modals that don't show them.
function fillCardPreview(view, card) {
    view.image.show(card);
    view.title.textContent = card.name || '';
    view.manaCost.innerHTML = renderManaSymbols(card.manaCost);
    view.typeLine.textContent = card.typeLine || '';
    view.oracleText.innerHTML = renderManaSymbols(card.oracleText);

    if (view.set) {
        view.set.textContent = formatSetLine(card);
    }

    if (view.legalities) {
        fillLegalityTable(view.legalities, card.legalities);
    }
}


// PRINTING AND FINISH DROPDOWNS

// Loads every printing of a card into a Printing dropdown.
async function fillPrintingSelect(select, oracleId, selectedId) {
    select.disabled = true;

    try {
        const printings =
            await fetchJson(`/cards/printings/${encodeURIComponent(oracleId)}`);

        select.replaceChildren(...printings.map(printing => new Option(
            `${printing.set_name} (${printing.set.toUpperCase()}) ` +
            `#${printing.collector_number}`,
            printing.id,
            false,
            printing.id === selectedId
        )));

        select.disabled = false;
    } catch (error) {
        console.error(error);
        select.replaceChildren(new Option('Unable to load printings', ''));
    }
}

// Lists the finishes a printing comes in, selecting `selected` if given.
function fillFinishSelect(select, finishes, selected = '') {
    if (finishes.length === 0) {
        resetSelect(select, 'No finishes available');
        return;
    }

    select.replaceChildren(...finishes.map(finish =>
        new Option(capitalize(finish), finish, false, finish === selected)
    ));

    select.disabled = false;
}

function resetSelect(select, placeholder) {
    select.replaceChildren(new Option(placeholder, ''));
    select.disabled = true;
}


// STORE PRICES (modals)

const PRICE_SOURCES = [
    { key: 'tcgplayer', label: 'TCGplayer' },
    { key: 'cardKingdom', label: 'Card Kingdom' }
];

const priceFormatter = new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD'
});

// Card conditions, best to worst. Matches services/conditions.js.
const CONDITIONS = [
    { code: 'NM', label: 'Near Mint' },
    { code: 'LP', label: 'Lightly Played' },
    { code: 'MP', label: 'Moderately Played' },
    { code: 'HP', label: 'Heavily Played' },
    { code: 'DMG', label: 'Damaged' }
];

const conditionLabel = code =>
    (CONDITIONS.find(condition => condition.code === code) || CONDITIONS[0]).label;

// "$1.23", or "≈$1.23" when the price is estimated from the Near Mint price.
function formatPrice({ price, estimated } = {}) {
    if (price == null) {
        return 'N/A';
    }

    return `${estimated ? '≈' : ''}${priceFormatter.format(price)}`;
}

// Loads TCGplayer and Card Kingdom prices into a price container, for a
// condition (Near Mint when not given). Each container tracks its latest
// request so a slow response for a previously selected printing, finish,
// or condition never overwrites a newer one.
async function loadCardPrices(container, scryfallId, finish, condition = 'NM') {
    const requestId = startPriceRequest(container);

    if (!scryfallId || !finish) {
        container.replaceChildren();
        return;
    }

    container.replaceChildren(createPriceMessage('Loading prices...'));

    try {
        const prices = await fetchJson(
            `/cards/prices/${encodeURIComponent(scryfallId)}` +
            `?finish=${encodeURIComponent(finish)}` +
            `&condition=${encodeURIComponent(condition)}`
        );

        if (container.dataset.requestId === requestId) {
            renderCardPrices(container, prices);
        }
    } catch (error) {
        console.error(error);

        if (container.dataset.requestId === requestId) {
            container.replaceChildren(createPriceMessage('Prices unavailable'));
        }
    }
}

// Marks a new request on a container (making any older one stale).
function startPriceRequest(container) {
    const requestId = String((Number(container.dataset.requestId) || 0) + 1);

    container.dataset.requestId = requestId;

    return requestId;
}

function clearCardPrices(container) {
    startPriceRequest(container);
    container.replaceChildren();
}

function renderCardPrices(container, prices) {
    const heading = document.createElement('div');

    heading.className = 'text-body-secondary small mb-1';
    heading.textContent = `${capitalize(prices.finish)} · ${conditionLabel(prices.condition)}`;

    const rows = PRICE_SOURCES.map(source =>
        createPriceRow(source.label, prices[source.key] || {})
    );

    container.replaceChildren(heading, ...rows);

    const estimated = PRICE_SOURCES
        .filter(source => prices[source.key]?.estimated)
        .map(source => source.label);

    if (estimated.length) {
        container.append(createPriceMessage(
            `≈ ${estimated.join(' and ')} ${estimated.length > 1 ? "don't" : "doesn't"} ` +
            `list ${conditionLabel(prices.condition)} prices, so this is estimated from Near Mint.`
        ));
    }
}

function createPriceRow(label, source) {
    const row = document.createElement('div');
    row.className = 'price-row';

    const name = document.createElement(source.url ? 'a' : 'span');
    name.textContent = label;

    if (source.url) {
        name.href = source.url;
        name.target = '_blank';
        name.rel = 'noopener noreferrer';
        name.className = 'link-light link-underline-opacity-25';
        name.title = `View on ${label}`;
    }

    const value = document.createElement('span');
    value.className = 'price-value';
    value.textContent = formatPrice(source);

    if (source.price == null) {
        value.classList.add('text-body-secondary');
    }

    if (source.estimated) {
        value.title = `Estimated from the Near Mint price (${priceFormatter.format(source.nearMintPrice)})`;
    }

    if (source.price != null && source.inStock === false && !source.estimated) {
        const stock = document.createElement('small');
        stock.className = 'text-body-secondary fw-normal ms-1';
        stock.textContent = '(out of stock)';
        value.appendChild(stock);
    }

    row.append(name, value);

    return row;
}

function createPriceMessage(text) {
    const message = document.createElement('small');

    message.className = 'text-body-secondary';
    message.textContent = text;

    return message;
}
