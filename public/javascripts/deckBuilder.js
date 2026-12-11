// Behavior for the deck builder (views/decks/show.ejs): card search, the Deck
// Card modal (view a card, change its printing), and the hover preview.
// Adding, removing, and saving are plain form posts handled by
// routes/decks.js. Uses helpers from shared.js and cardDisplay.js.

const selectedCard = byId('deckSelectedCard');
const selectedImage = byId('deckSelectedImage');
const previewImage = byId('deckPreviewImage');


// CARD SEARCH

createCardSearch({
    input: byId('deckCardSearch'),
    suggestions: byId('deckCardSuggestions'),
    onType: () => selectedCard.classList.add('d-none'),
    onSelect: showSelectedCard
});

// Shows the picked card and fills its Scryfall ID into the add forms.
async function showSelectedCard(cardName) {
    try {
        const card =
            await fetchJson(`/cards/scryfall-card?name=${encodeURIComponent(cardName)}`);

        const face = card.card_faces?.[0] || {};

        selectedImage.src =
            card.image_uris?.normal || face.image_uris?.normal || '';

        selectedImage.alt = card.name;
        byId('deckSelectedName').textContent = card.name;
        byId('deckSelectedType').textContent =
            card.type_line || face.type_line || '';

        document.querySelectorAll('.selected-scryfall-id').forEach(input => {
            input.value = card.id;
        });

        selectedCard.classList.remove('d-none');
    } catch (error) {
        console.error(error);
    }
}


// DECK CARD MODAL (view a card and change its printing)

const cardModal = {
    element: byId('deckCardModal'),
    form: byId('deckCardForm'),
    printing: byId('deckCardPrinting'),
    finish: byId('deckCardFinish'),
    saveButton: byId('deckCardSaveButton'),
    prices: byId('deckCardPrices'),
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

// The deck card shown in the modal: its saved printing and finish.
let openCard = null;

// Counts printing loads so a slow response can't replace a newer one.
let printingRequest = 0;

// Cards and commanders carry data-entry-url and their saved printing.
document.querySelectorAll('[data-entry-url]').forEach(button => {
    button.addEventListener('click', () => openDeckCard(button.dataset));
});

async function openDeckCard({ entryUrl, scryfallId, oracleId, finish }) {
    openCard = { scryfallId, finish };

    cardModal.form.action = `${entryUrl}?_method=PATCH`;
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

// Updates prices and enables Save only when the printing or finish changed.
function printingChanged() {
    loadCardPrices(cardModal.prices, chosenPrinting(), cardModal.finish.value);

    cardModal.saveButton.disabled =
        chosenPrinting() === openCard.scryfallId &&
        cardModal.finish.value === openCard.finish;
}

cardModal.printing.addEventListener('change', () => {
    showPrinting(cardModal.printing.value, cardModal.finish.value);
});

cardModal.finish.addEventListener('change', printingChanged);


// HOVER PREVIEW

document.querySelectorAll('[data-image]').forEach(element => {
    element.addEventListener('mouseenter', () => {
        if (element.dataset.image) {
            previewImage.src = element.dataset.image;
        }
    });
});


// CONFIRMATIONS

document.querySelectorAll('form[data-confirm]').forEach(form => {
    form.addEventListener('submit', event => {
        if (!confirm(form.dataset.confirm)) {
            event.preventDefault();
        }
    });
});
