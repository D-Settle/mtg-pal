// Behavior for the New Deck modal (views/decks/newDeckModal.ejs): searching
// for a commander and checking it can lead a deck before the form is sent.
// Uses helpers from shared.js and cardDisplay.js.

const newDeck = {
    modal: byId('newDeckModal'),
    form: byId('newDeckForm'),
    name: byId('newDeckName'),
    commander: byId('newDeckCommander'),
    image: byId('newDeckCommanderImage'),
    commanderName: byId('newDeckCommanderName'),
    type: byId('newDeckCommanderType'),
    message: byId('newDeckCommanderMessage'),
    scryfallId: byId('newDeckScryfallId'),
    createButton: byId('newDeckCreateButton')
};

const commanderSearch = createCardSearch({
    input: byId('newDeckCommanderSearch'),
    suggestions: byId('newDeckCommanderSuggestions'),
    onType: clearCommander,
    onSelect: chooseCommander
});

// Shows the picked card and whether it can be a commander. A card that
// can't be one blocks the Create button until another card is chosen.
async function chooseCommander(cardName) {
    try {
        const scryfallCard =
            await fetchJson(`/cards/scryfall-card?name=${encodeURIComponent(cardName)}`);

        const card = fromScryfall(scryfallCard);
        const check = await fetchJson(`/decks/commander-check/${card.scryfallId}`);

        newDeck.image.src = card.imageUrl;
        newDeck.image.alt = card.name;
        newDeck.commanderName.textContent = card.name;
        newDeck.type.textContent = card.typeLine;

        newDeck.message.textContent = check.ok ? 'Can be your commander.' : check.message;
        newDeck.message.className = `small ${check.ok ? 'text-success' : 'text-danger'}`;

        newDeck.scryfallId.value = check.ok ? card.scryfallId : '';
        newDeck.createButton.disabled = !check.ok;
        newDeck.commander.classList.remove('d-none');
    } catch (error) {
        console.error(error);
    }
}

function clearCommander() {
    newDeck.scryfallId.value = '';
    newDeck.commander.classList.add('d-none');
    newDeck.createButton.disabled = false;
}

newDeck.modal.addEventListener('shown.bs.modal', () => newDeck.name.focus());

newDeck.modal.addEventListener('hidden.bs.modal', () => {
    newDeck.form.reset();
    commanderSearch.clear();
    clearCommander();
});
