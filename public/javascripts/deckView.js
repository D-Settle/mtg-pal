// Viewing a deck (views/decks/show.ejs), for its owner and for everyone
// else: the List / Cards toggle, the deck's value and card prices, and the
// hover preview. For people who don't own the deck (read-only), clicking a
// card shows it large. Editing is in deckBuilder.js (owner only). Uses
// helpers from shared.js and cardDisplay.js.

const previewImage = byId('deckPreviewImage');


// LIST / CARDS VIEW
// The saved choice is applied by an inline script in show.ejs before the page
// paints; these buttons switch views and remember the choice.

const deckBoards = byId('deckBoards');
const viewButtons = document.querySelectorAll('[data-deck-view]');

function showDeckView(view) {
    deckBoards.className = `deck-view-${view}`;

    viewButtons.forEach(button => {
        const active = button.dataset.deckView === view;
        button.classList.toggle('active', active);
        button.setAttribute('aria-pressed', active);
    });
}

viewButtons.forEach(button => {
    button.addEventListener('click', () => {
        localStorage.setItem('deckView', button.dataset.deckView);
        showDeckView(button.dataset.deckView);
    });
});

showDeckView(deckBoards.className === 'deck-view-list' ? 'list' : 'cards');


// DECK VALUE AND CARD PRICES
// Totals for the commanders + the 99 at each store, plus a note with the
// sideboard's value and anything left out or estimated. The same request
// gives each card's price for the list view.

async function loadDeckValue() {
    const bar = byId('deckValue');

    if (!bar) {
        return;
    }

    try {
        const totals = await fetchJson(bar.dataset.pricesUrl);
        fillCardPrices(totals.cards);
        const notes = [];
        let anyEstimated = false;

        for (const store of bar.querySelectorAll('[data-store]')) {
            const key = store.dataset.store;
            const { label } = PRICE_SOURCES.find(source => source.key === key);
            const { total, unpriced, estimated } = totals.deck[key];

            store.querySelector('.deck-value-total').textContent =
                `${estimated ? '≈' : ''}${priceFormatter.format(total)}`;

            anyEstimated = anyEstimated || estimated || totals.sideboard[key].estimated;

            if (unpriced) {
                notes.push(`${unpriced} card${unpriced === 1 ? '' : 's'} without a ${label} price`);
            }
        }

        const sideboard = totals.sideboard;

        if (sideboard.tcgplayer.total || sideboard.cardKingdom.total) {
            notes.push(
                `sideboard adds ${priceFormatter.format(sideboard.tcgplayer.total)} / ` +
                `${priceFormatter.format(sideboard.cardKingdom.total)}`
            );
        }

        if (anyEstimated) {
            notes.push('played cards partly estimated (≈)');
        }

        byId('deckValueNote').textContent = notes.join(' · ');
    } catch (error) {
        console.error(error);
        bar.querySelectorAll('.deck-value-total').forEach(total => {
            total.textContent = 'N/A';
        });
        byId('deckValueNote').textContent = 'Prices are unavailable right now.';
        fillCardPrices({});
    }
}

// Shows one copy's price at each store on every list row, linking to the
// store when it has a link. "N/A" when a store has no price.
function fillCardPrices(cards) {
    document.querySelectorAll('[data-prices-for]').forEach(row => {
        const cardPrices = cards[row.dataset.pricesFor] || {};

        row.querySelectorAll('[data-store]').forEach(link => {
            const { label } = PRICE_SOURCES.find(source => source.key === link.dataset.store);
            const price = cardPrices[link.dataset.store];

            link.querySelector('.deck-card-price-value').textContent = formatPrice(price);
            link.classList.toggle('text-body-secondary', price?.price == null);

            if (price?.url) {
                link.href = price.url;
                link.title = `${label}${price.estimated ? ' (estimated for this condition)' : ''}`;
            } else {
                link.removeAttribute('href');
                link.title = label;
            }
        });
    });
}

loadDeckValue();


// HOVER PREVIEW
// Hovering a card shows it in the preview panel. When the window is too
// narrow for the panel (it's hidden below 992px), the card floats beside the
// pointer instead. Touch screens skip this; tapping opens the card.

const hoverPreview = byId('deckHoverPreview');
const canHover = window.matchMedia('(hover: hover) and (pointer: fine)');

// Gap between the pointer and the floating card, and from the window edges.
const HOVER_OFFSET = 16;

const previewPanelShown = () => previewImage.offsetParent !== null;

// Places the floating card right of the pointer, or left of it when there's
// no room, keeping it inside the window.
function placeHoverPreview(event) {
    const { width, height } = hoverPreview.getBoundingClientRect();

    let left = event.clientX + HOVER_OFFSET;

    if (left + width > window.innerWidth - HOVER_OFFSET) {
        left = event.clientX - HOVER_OFFSET - width;
    }

    const top = Math.min(
        Math.max(event.clientY - height / 2, HOVER_OFFSET),
        window.innerHeight - height - HOVER_OFFSET
    );

    hoverPreview.style.left = `${Math.max(left, HOVER_OFFSET)}px`;
    hoverPreview.style.top = `${Math.max(top, HOVER_OFFSET)}px`;
}

document.querySelectorAll('[data-image]').forEach(element => {
    element.addEventListener('mouseenter', event => {
        if (!element.dataset.image) {
            return;
        }

        previewImage.src = element.dataset.image;

        if (!previewPanelShown() && canHover.matches) {
            hoverPreview.src = element.dataset.image;
            hoverPreview.alt = element.querySelector('img')?.alt || '';
            hoverPreview.classList.remove('d-none');
            placeHoverPreview(event);
        }
    });

    element.addEventListener('mousemove', event => {
        if (!hoverPreview.classList.contains('d-none')) {
            placeHoverPreview(event);
        }
    });

    element.addEventListener('mouseleave', () => {
        hoverPreview.classList.add('d-none');
    });
});

// Clicking a card opens its modal; don't leave the floating card on top.
document.addEventListener('click', () => hoverPreview.classList.add('d-none'));


// READ-ONLY CARD VIEW
// For people who don't own the deck, clicking a card shows its image large
// (the Deck Card modal, with its editing, is only for the owner).

const cardImageModal = byId('cardImageModal');

if (cardImageModal) {
    const largeImage = byId('cardImageModalImage');

    document.querySelectorAll('[data-image]').forEach(element => {
        element.addEventListener('click', event => {
            // Store price links open the store instead.
            if (!element.dataset.image || event.target.closest('a')) {
                return;
            }

            largeImage.src = element.dataset.image;
            largeImage.alt = element.querySelector('img')?.alt ||
                element.querySelector('.deck-card-name')?.textContent.trim() || '';

            bootstrap.Modal.getOrCreateInstance(cardImageModal).show();
        });
    });
}
