// Editing a deck (views/decks/show.ejs, loaded only for the deck's owner):
// card search and adding, and the Deck Card modal (view a card, change its
// printing, change its quantity). Viewing (List / Cards, value, prices,
// hover preview) is in deckView.js. Adding, removing, and saving are plain
// form posts handled by routes/decks.js. Uses helpers from shared.js and
// cardDisplay.js.


// CARD SEARCH AND ADDING
// Picking a card shows it with Printing, Finish, and Condition dropdowns and
// its prices; the add forms send those choices.

const addPanel = {
    element: byId('deckSelectedCard'),
    printing: byId('deckSelectedPrinting'),
    finish: byId('deckSelectedFinish'),
    condition: byId('deckSelectedCondition'),
    prices: byId('deckSelectedPrices'),
    buttons: byId('deckSelectedCard').querySelectorAll('form button'),
    image: createCardImage(byId('deckSelectedImage'), byId('deckSelectedFlipButton'))
};

// The printing shown in the panel.
let selectedPrinting = null;

// Counts printing loads so a slow response can't replace a newer one.
let addPanelRequest = 0;

createCardSearch({
    input: byId('deckCardSearch'),
    suggestions: byId('deckCardSuggestions'),
    onType: () => addPanel.element.classList.add('d-none'),
    onSelect: selectCardToAdd
});

// Shows the picked card (its default printing) and loads its other printings.
async function selectCardToAdd(cardName) {
    const request = ++addPanelRequest;

    try {
        const card = fromScryfall(
            await fetchJson(`/cards/scryfall-card?name=${encodeURIComponent(cardName)}`)
        );

        if (request !== addPanelRequest) {
            return;
        }

        addPanel.condition.value = 'NM';
        showPrintingToAdd(card);
        addPanel.element.classList.remove('d-none');

        await fillPrintingSelect(addPanel.printing, card.oracleId, card.scryfallId);
    } catch (error) {
        console.error(error);
    }
}

// Shows one printing in the panel, keeping the chosen finish if it has one.
function showPrintingToAdd(card) {
    const finish = card.finishes.includes(addPanel.finish.value)
        ? addPanel.finish.value
        : (card.finishes.includes('nonfoil') ? 'nonfoil' : card.finishes[0]);

    selectedPrinting = card;
    addPanel.image.show(card);
    byId('deckSelectedName').textContent = card.name;
    byId('deckSelectedManaCost').innerHTML = renderManaSymbols(card.manaCost);
    byId('deckSelectedType').textContent = card.typeLine;
    fillFinishSelect(addPanel.finish, card.finishes, finish);
    addChoicesChanged();
}

// Copies the choices into the add forms and refreshes the prices.
function addChoicesChanged() {
    const choices = {
        'selected-scryfall-id': selectedPrinting?.scryfallId || '',
        'selected-finish': addPanel.finish.value,
        'selected-condition': addPanel.condition.value
    };

    for (const [className, value] of Object.entries(choices)) {
        addPanel.element.querySelectorAll(`.${className}`).forEach(input => {
            input.value = value;
        });
    }

    addPanel.buttons.forEach(button => {
        button.disabled = !choices['selected-scryfall-id'] || !choices['selected-finish'];
    });

    loadCardPrices(
        addPanel.prices,
        choices['selected-scryfall-id'],
        choices['selected-finish'],
        choices['selected-condition']
    );
}

addPanel.printing.addEventListener('change', async () => {
    const scryfallId = addPanel.printing.value;
    const request = ++addPanelRequest;

    if (!scryfallId) {
        return;
    }

    try {
        const card = fromScryfall(
            await fetchJson(`/cards/printing/${encodeURIComponent(scryfallId)}`)
        );

        if (request === addPanelRequest) {
            showPrintingToAdd(card);
        }
    } catch (error) {
        console.error(error);
    }
});

addPanel.finish.addEventListener('change', addChoicesChanged);
addPanel.condition.addEventListener('change', addChoicesChanged);


// DECK CARD MODAL (view a card and change its printing)

const cardModal = {
    element: byId('deckCardModal'),
    form: byId('deckCardForm'),
    printing: byId('deckCardPrinting'),
    finish: byId('deckCardFinish'),
    condition: byId('deckCardCondition'),
    saveButton: byId('deckCardSaveButton'),
    prices: byId('deckCardPrices'),
    actions: byId('deckCardActions'),
    actionForm: byId('deckCardActionForm'),
    preview: {
        image: createCardImage(byId('deckCardImage'), byId('deckCardFlipButton')),
        title: byId('deckCardTitle'),
        manaCost: byId('deckCardManaCost'),
        typeLine: byId('deckCardTypeLine'),
        oracleText: byId('deckCardOracleText'),
        set: byId('deckCardSet'),
        legalities: byId('deckCardLegalities')
    }
};

// The deck card shown in the modal: its saved printing, finish, and condition.
let openCard = null;

// Counts printing loads so a slow response can't replace a newer one.
let printingRequest = 0;

// Cards and commanders carry data-entry-url and their saved printing.
document.querySelectorAll('[data-entry-url]').forEach(button => {
    button.addEventListener('click', () => openDeckCard(button.dataset));
});

async function openDeckCard({
    entryUrl, scryfallId, oracleId, finish, condition, board, quantity, multiple
}) {
    openCard = { scryfallId, finish, condition: condition || 'NM' };
    cardModal.condition.value = openCard.condition;

    cardModal.form.action = `${entryUrl}?_method=PATCH`;
    showCardActions(entryUrl, board, quantity, multiple === 'true');
    cardModal.saveButton.disabled = true;
    fillCardPreview(cardModal.preview, {});
    resetSelect(cardModal.printing, 'Loading printings...');
    resetSelect(cardModal.finish, '…');
    clearCardPrices(cardModal.prices);

    bootstrap.Modal.getOrCreateInstance(cardModal.element).show();

    await Promise.all([
        showPrinting(scryfallId, finish),
        fillPrintingSelect(cardModal.printing, oracleId, scryfallId)
    ]);
}

// Sets up the quantity, move, and remove buttons for a deck or sideboard
// card. Commanders have no board, so the buttons are hidden for them.
function showCardActions(entryUrl, board, quantity, allowsMultiple) {
    cardModal.actions.classList.toggle('d-none', !board);

    if (!board) {
        return;
    }

    const inDeck = board === 'mainboard';

    cardModal.actionForm.action = `${entryUrl}?_method=PATCH`;

    byId('deckCardQuantity').textContent =
        `${quantity} in ${inDeck ? 'deck' : 'sideboard'}`;

    byId('deckCardMoveButton').textContent =
        inDeck ? 'Move to Sideboard' : 'Move to Deck';

    byId('deckCardRemoveButton')
        .setAttribute('formaction', `${entryUrl}?_method=DELETE`);

    cardModal.actions.querySelectorAll('[data-needs-multiple]').forEach(button => {
        button.classList.toggle('d-none', !allowsMultiple);
    });
}

// The printing chosen in the dropdown (or the saved one while it loads).
const chosenPrinting = () => cardModal.printing.value || openCard.scryfallId;

// Shows a printing in the modal, keeping the chosen finish if it has one.
async function showPrinting(scryfallId, finish) {
    const request = ++printingRequest;

    try {
        const card = fromScryfall(
            await fetchJson(`/cards/printing/${encodeURIComponent(scryfallId)}`)
        );

        if (request !== printingRequest) {
            return;
        }

        fillCardPreview(cardModal.preview, card);
        fillFinishSelect(cardModal.finish, card.finishes, finish);
        printingChanged();
    } catch (error) {
        console.error(error);
    }
}

// Updates prices and enables Save only when the printing, finish, or
// condition changed.
function printingChanged() {
    loadCardPrices(
        cardModal.prices,
        chosenPrinting(),
        cardModal.finish.value,
        cardModal.condition.value
    );

    cardModal.saveButton.disabled =
        chosenPrinting() === openCard.scryfallId &&
        cardModal.finish.value === openCard.finish &&
        cardModal.condition.value === openCard.condition;
}

cardModal.printing.addEventListener('change', () => {
    showPrinting(cardModal.printing.value, cardModal.finish.value);
});

cardModal.finish.addEventListener('change', printingChanged);
cardModal.condition.addEventListener('change', printingChanged);
