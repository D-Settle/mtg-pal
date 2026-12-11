// Behavior for the collection page (views/cards/index.ejs): the Add Card,
// Card Details, and Edit Card modals, quantity updates, filtering, sorting,
// and store prices. Uses helpers from shared.js and cardDisplay.js.


// QUANTITIES

// Saves quantity changes without reloading the page. `onSaved` receives the
// saved quantity; on failure the input goes back to its last saved value.
function handleQuantityForm(form, onSaved) {
    const input = form.elements.quantity;

    form.addEventListener('submit', event => event.preventDefault());

    input.addEventListener('change', async () => {
        try {
            const result = await fetchJson(form.action, {
                method: 'POST',
                body: new URLSearchParams(new FormData(form))
            });

            onSaved(result.quantity);
        } catch (error) {
            console.error(error);
            input.value = input.defaultValue;
        }
    });
}

// Updates a card's quantity box and sort data in the collection grid.
function syncGridQuantity(cardId, quantity) {
    const card =
        document.querySelector(`.collection-card[data-card-id="${cardId}"]`);

    if (card) {
        card.dataset.quantity = quantity;
        setInputValue(card.querySelector('input[name="quantity"]'), quantity);
        updateCollectionValue();
    }
}

document.querySelectorAll('.collection-card').forEach(card => {
    handleQuantityForm(
        card.querySelector('.quantity-overlay'),
        quantity => syncGridQuantity(card.dataset.cardId, quantity)
    );
});


// ADD CARD MODAL

const addModal = {
    element: byId('addCardModal'),
    form: byId('addCardModalForm'),
    nameInput: byId('modalCardName'),
    suggestions: byId('modalCardSuggestions'),
    details: byId('modalCardDetails'),
    printing: byId('modalPrinting'),
    finish: byId('modalFinish'),
    condition: byId('modalCondition'),
    scryfallId: byId('modalScryfallId'),
    submitButton: byId('modalAddCardButton'),
    prices: byId('modalCardPrices'),
    preview: {
        image: createCardImage(byId('modalCardImage'), byId('modalFlipCardButton')),
        title: byId('modalCardTitle'),
        manaCost: byId('modalCardManaCost'),
        typeLine: byId('modalCardTypeLine'),
        oracleText: byId('modalCardOracleText'),
        legalities: byId('modalCardLegalities')
    }
};

// Name search: typing hides the previously selected card until a new one is picked.
const addCardSearch = createCardSearch({
    input: addModal.nameInput,
    suggestions: addModal.suggestions,
    onSelect: selectCardToAdd,
    onType: () => {
        addModal.submitButton.disabled = true;
        addModal.details.classList.add('d-none');
    }
});

// Loads the chosen card and its printings into the Add Card form.
async function selectCardToAdd(cardName) {
    try {
        const card =
            await fetchJson(`/cards/scryfall-card?name=${encodeURIComponent(cardName)}`);

        showPrintingToAdd(card);
        await fillPrintingSelect(addModal.printing, card.oracle_id, card.id);

        addModal.details.classList.remove('d-none');
        addModal.submitButton.disabled = false;
    } catch (error) {
        console.error(error);
    }
}

// Shows one Scryfall printing in the Add Card preview.
function showPrintingToAdd(scryfallCard) {
    const card = fromScryfall(scryfallCard);

    addModal.scryfallId.value = card.scryfallId || '';
    fillCardPreview(addModal.preview, card);
    fillFinishSelect(addModal.finish, card.finishes);
    loadAddModalPrices();
}

function loadAddModalPrices() {
    loadCardPrices(
        addModal.prices,
        addModal.scryfallId.value,
        addModal.finish.value,
        addModal.condition.value
    );
}

addModal.printing.addEventListener('change', async () => {
    const scryfallId = addModal.printing.value;

    if (!scryfallId) {
        return;
    }

    try {
        showPrintingToAdd(
            await fetchJson(`/cards/printing/${encodeURIComponent(scryfallId)}`)
        );
    } catch (error) {
        console.error(error);
    }
});

addModal.finish.addEventListener('change', loadAddModalPrices);
addModal.condition.addEventListener('change', loadAddModalPrices);

// Resets the Add Card modal whenever it is closed.
addModal.element.addEventListener('hidden.bs.modal', () => {
    addModal.form.reset();
    addModal.scryfallId.value = '';
    addCardSearch.clear();
    addModal.details.classList.add('d-none');
    addModal.submitButton.disabled = true;

    resetSelect(addModal.printing, 'Select a card first');
    resetSelect(addModal.finish, 'Select a printing first');
    fillCardPreview(addModal.preview, {});
    clearCardPrices(addModal.prices);
});


// CARD DETAILS MODAL

const detailsModal = {
    element: byId('cardDetailsModal'),
    quantityForm: byId('detailsQuantityForm'),
    quantity: byId('detailsQuantity'),
    updatedAt: byId('detailsUpdatedAt'),
    editButton: byId('detailsEditButton'),
    deleteForm: byId('detailsDeleteForm'),
    condition: byId('detailsCardCondition'),
    prices: byId('detailsCardPrices'),
    preview: {
        image: createCardImage(byId('detailsCardImage'), byId('detailsFlipCardButton')),
        title: byId('detailsCardTitle'),
        manaCost: byId('detailsManaCost'),
        typeLine: byId('detailsCardTypeLine'),
        oracleText: byId('detailsCardOracleText'),
        set: byId('detailsCardSet'),
        legalities: byId('detailsCardLegalities')
    }
};

// The saved card currently shown in Card Details (and being edited).
let currentDetailsCard = null;

document.querySelectorAll('.card-details-button').forEach(button => {
    button.addEventListener('click', async () => {
        try {
            showCardDetails(
                await fetchJson(`/cards/${encodeURIComponent(button.dataset.cardId)}/data`)
            );
        } catch (error) {
            console.error(error);
        }
    });
});

function showCardDetails(card) {
    currentDetailsCard = card;

    fillCardPreview(detailsModal.preview, card);

    detailsModal.updatedAt.textContent = card.updatedAt
        ? `Updated at: ${new Date(card.updatedAt).toLocaleString()}`
        : '';

    setInputValue(detailsModal.quantity, card.quantity);
    detailsModal.quantityForm.action = `/cards/${card._id}/quantity?_method=PATCH`;
    detailsModal.deleteForm.action = `/cards/${card._id}?_method=DELETE`;

    detailsModal.condition.textContent = conditionLabel(card.condition);

    loadCardPrices(detailsModal.prices, card.scryfallId, card.finish, card.condition);
}

handleQuantityForm(detailsModal.quantityForm, quantity => {
    setInputValue(detailsModal.quantity, quantity);
    syncGridQuantity(currentDetailsCard._id, quantity);
});

// Swaps the Card Details modal for the Edit Card modal.
detailsModal.editButton.addEventListener('click', async () => {
    if (!currentDetailsCard) {
        return;
    }

    try {
        await openEditCard(currentDetailsCard);

        detailsModal.element.addEventListener(
            'hidden.bs.modal',
            () => bootstrap.Modal.getOrCreateInstance(editModal.element).show(),
            { once: true }
        );

        bootstrap.Modal.getInstance(detailsModal.element).hide();
    } catch (error) {
        console.error(error);
    }
});


// EDIT CARD MODAL

const editModal = {
    element: byId('editCardModal'),
    form: byId('editCardModalForm'),
    name: byId('editCardName'),
    printing: byId('editPrinting'),
    finish: byId('editFinish'),
    condition: byId('editCondition'),
    quantity: byId('editQuantity'),
    saveButton: byId('editCardSaveButton'),
    prices: byId('editCardPrices'),
    preview: {
        image: createCardImage(byId('editCardImage')),
        title: byId('editCardTitle'),
        manaCost: byId('editCardManaCost'),
        typeLine: byId('editCardTypeLine'),
        oracleText: byId('editCardOracleText'),
        set: byId('editCardSet')
    }
};

// The Scryfall printing currently selected in the Edit Card modal.
let editPrintingId = null;

// Fills the Edit Card modal with a saved card.
async function openEditCard(card) {
    editPrintingId = card.scryfallId;
    editModal.name.value = card.name || '';
    editModal.quantity.value = card.quantity || 1;
    editModal.condition.value = card.condition || 'NM';

    fillCardPreview(editModal.preview, card);
    fillFinishSelect(editModal.finish, [card.finish], card.finish);

    await fillPrintingSelect(editModal.printing, card.oracleId, card.scryfallId);

    // Lists every finish the saved printing comes in.
    try {
        const printing = fromScryfall(
            await fetchJson(`/cards/printing/${encodeURIComponent(card.scryfallId)}`)
        );

        fillFinishSelect(editModal.finish, printing.finishes, card.finish);
    } catch (error) {
        console.error(error);
    }

    // Not awaited so the modal opens without waiting on prices.
    loadEditModalPrices();
}

function loadEditModalPrices() {
    loadCardPrices(
        editModal.prices,
        editPrintingId,
        editModal.finish.value,
        editModal.condition.value
    );
}

editModal.printing.addEventListener('change', async () => {
    const scryfallId = editModal.printing.value;

    if (!scryfallId) {
        return;
    }

    try {
        const card = fromScryfall(
            await fetchJson(`/cards/printing/${encodeURIComponent(scryfallId)}`)
        );

        editPrintingId = card.scryfallId;
        fillCardPreview(editModal.preview, card);
        fillFinishSelect(editModal.finish, card.finishes);
        loadEditModalPrices();
    } catch (error) {
        console.error(error);
    }
});

editModal.finish.addEventListener('change', loadEditModalPrices);
editModal.condition.addEventListener('change', loadEditModalPrices);

// Saves printing, finish, condition, and quantity changes, then reloads
// the collection.
editModal.form.addEventListener('submit', async event => {
    event.preventDefault();

    if (!currentDetailsCard || !editPrintingId) {
        return;
    }

    editModal.saveButton.disabled = true;

    try {
        await fetchJson(
            `/cards/${encodeURIComponent(currentDetailsCard._id)}?_method=PATCH`,
            {
                method: 'POST',
                body: new URLSearchParams({
                    scryfallId: editPrintingId,
                    finish: editModal.finish.value,
                    condition: editModal.condition.value,
                    quantity: editModal.quantity.value
                })
            }
        );

        window.location.href = '/cards';
    } catch (error) {
        console.error(error);
        editModal.saveButton.disabled = false;
    }
});


// COLLECTION FILTERS AND SORTING

const collectionGrid = byId('collectionGrid');
const collectionCards = Array.from(document.querySelectorAll('.collection-card'));
const collectionSort = byId('collectionSort');

const filters = {
    search: byId('collectionSearch'),
    colors: Array.from(document.querySelectorAll('.color-filter')),
    colorless: byId('filterColorless'),
    type: byId('typeFilter'),
    rarity: byId('rarityFilter'),
    finish: byId('finishFilter')
};

const splitList = value => (value ? value.split(',') : []);

// Shows only the cards that match the search box and every active filter.
// Selected colors must match a card's color identity exactly.
function filterCollection() {
    const searchTerm = filters.search.value.trim().toLowerCase();
    const selectedColors = filters.colors.filter(input => input.checked).map(input => input.value);
    const colorless = filters.colorless.checked;

    for (const card of collectionCards) {
        const colors = splitList(card.dataset.colors);

        const matchesColor =
            (selectedColors.length === 0 && !colorless) ||
            (colorless && colors.length === 0) ||
            (
                selectedColors.length > 0 &&
                colors.length === selectedColors.length &&
                selectedColors.every(color => colors.includes(color))
            );

        const visible =
            (card.dataset.name || '').includes(searchTerm) &&
            matchesColor &&
            (!filters.type.value || splitList(card.dataset.types).includes(filters.type.value)) &&
            (!filters.rarity.value || card.dataset.rarity === filters.rarity.value) &&
            (!filters.finish.value || card.dataset.finish === filters.finish.value);

        card.classList.toggle('d-none', !visible);
    }
}

const SORT_ORDERS = {
    'name-asc': (a, b) => a.dataset.name.localeCompare(b.dataset.name),
    'name-desc': (a, b) => b.dataset.name.localeCompare(a.dataset.name),
    'newest': (a, b) => Number(b.dataset.created) - Number(a.dataset.created),
    'oldest': (a, b) => Number(a.dataset.created) - Number(b.dataset.created),
    'quantity-desc': (a, b) => Number(b.dataset.quantity) - Number(a.dataset.quantity)
};

function sortCollection() {
    const compare = SORT_ORDERS[collectionSort.value];

    if (compare) {
        collectionGrid.append(...[...collectionCards].sort(compare));
    }
}

filters.search.addEventListener('input', filterCollection);

for (const input of [filters.colorless, filters.type, filters.rarity, filters.finish, ...filters.colors]) {
    input.addEventListener('change', filterCollection);
}

collectionSort.addEventListener('change', sortCollection);


// COLLECTION PRICES

const priceSourceToggles = Array.from(document.querySelectorAll('.price-source-toggle'));

const PRICE_SOURCES_STORAGE_KEY = 'mtgpal.priceSources';

// Both stores are shown until the user changes the toggles.
const DEFAULT_PRICE_SOURCES = ['tcgplayer', 'cardKingdom'];


// The user's last toggle choice in this browser.
function getSavedPriceSources() {
    try {
        const saved = JSON.parse(localStorage.getItem(PRICE_SOURCES_STORAGE_KEY));

        if (Array.isArray(saved)) {
            return saved;
        }
    } catch (error) {
        // Storage can be unavailable (e.g. private browsing).
    }

    return DEFAULT_PRICE_SOURCES;
}

function savePriceSources(sources) {
    try {
        localStorage.setItem(PRICE_SOURCES_STORAGE_KEY, JSON.stringify(sources));
    } catch (error) {
        // Not saving the preference is harmless.
    }
}

// Shows the selected stores' prices under each card. Visibility is
// controlled by classes on the grid (see .show-tcgplayer in app.css).
function applyPriceSources() {
    for (const toggle of priceSourceToggles) {
        collectionGrid.classList.toggle(`show-${toggle.value}`, toggle.checked);
    }

    return priceSourceToggles
        .filter(toggle => toggle.checked)
        .map(toggle => toggle.value);
}

// Each card's prices (for its condition), by card id, once loaded.
let collectionPrices = null;

// Loads prices for every card in one request, for the prices under each
// card and the collection value.
async function loadCollectionPrices() {
    if (collectionCards.length === 0) {
        return;
    }

    try {
        collectionPrices = await fetchJson('/cards/prices');

        document.querySelectorAll('.collection-card-prices').forEach(container => {
            fillCollectionCardPrices(container, collectionPrices[container.dataset.cardId]);
        });

        updateCollectionValue();
    } catch (error) {
        console.error(error);

        document.querySelectorAll('.collection-price .price-value, .collection-value-total').forEach(value => {
            value.textContent = 'N/A';
            value.title = 'Prices unavailable';
        });
    }
}

function fillCollectionCardPrices(container, cardPrices) {
    container.querySelectorAll('.collection-price').forEach(link => {
        const { label } = PRICE_SOURCES.find(source => source.key === link.dataset.source);
        const source = cardPrices?.[link.dataset.source] || {};
        const value = link.querySelector('.price-value');

        value.textContent = formatPrice(source);
        value.classList.toggle('text-body-secondary', source.price == null);

        if (source.url) {
            link.href = source.url;
            link.title = `View on ${label}`;
        } else {
            link.removeAttribute('href');
            link.title = `Not available on ${label}`;
        }

        if (source.estimated) {
            link.title += ` (estimated for ${conditionLabel(cardPrices.condition)})`;
        } else if (source.price != null && source.inStock === false) {
            link.title += ' (out of stock)';
        }
    });
}


// COLLECTION VALUE

// Adds up each store's price × quantity across the whole collection, using
// each card's condition. Cards a store has no price for are left out of
// that store's total and counted in the note.
function updateCollectionValue() {
    const bar = byId('collectionValue');

    if (!bar || !collectionPrices) {
        return;
    }

    const notes = [];
    let anyEstimated = false;

    for (const store of bar.querySelectorAll('.collection-value-store')) {
        const key = store.dataset.source;
        const { label } = PRICE_SOURCES.find(source => source.key === key);
        let total = 0;
        let unpriced = 0;

        for (const card of collectionCards) {
            const price = collectionPrices[card.dataset.cardId]?.[key];
            const quantity = Number(card.dataset.quantity) || 0;

            if (price?.price == null) {
                unpriced += quantity;
                continue;
            }

            total += price.price * quantity;
            anyEstimated = anyEstimated || price.estimated;
        }

        store.querySelector('.collection-value-total').textContent = priceFormatter.format(total);
        store.title = `Total at ${label}`;

        if (unpriced) {
            notes.push(`${unpriced} card${unpriced === 1 ? '' : 's'} without a ${label} price`);
        }
    }

    if (anyEstimated) {
        notes.push('played cards partly estimated (≈)');
    }

    byId('collectionValueNote').textContent = notes.join(' · ');
}

const savedPriceSources = getSavedPriceSources();

for (const toggle of priceSourceToggles) {
    toggle.checked = savedPriceSources.includes(toggle.value);
    toggle.addEventListener('change', () => savePriceSources(applyPriceSources()));
}

applyPriceSources();
loadCollectionPrices();
