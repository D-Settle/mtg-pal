// Browser helpers shared by the collection page and the deck builder.
// Load this before the page's own script.


// Fetches JSON from the server and throws if the request fails.
async function fetchJson(url, options = {}) {
    const response = await fetch(url, {
        ...options,
        headers: { 'Accept': 'application/json', ...options.headers }
    });

    if (!response.ok) {
        throw new Error(`Request to ${url} failed (${response.status}).`);
    }

    return response.json();
}


// MANA SYMBOLS

const MANA_SYMBOLS = new Set([
    'W', 'U', 'B', 'R', 'G', 'C', 'T', 'Q', 'X', 'Y',
    ...Array.from({ length: 21 }, (_, number) => String(number)),
    'W/U', 'W/B', 'U/B', 'U/R', 'B/R', 'B/G', 'R/G', 'R/W', 'G/W', 'G/U'
]);

const escapeHtml = text =>
    text.replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`);

// Converts symbols like {2}{G} into mana symbol images. Returns HTML.
function renderManaSymbols(text) {
    return escapeHtml(text || '').replace(/\{([^}]+)\}/g, (match, symbol) =>
        MANA_SYMBOLS.has(symbol)
            ? `<img src="/images/mana/${symbol.replace('/', '')}.svg" ` +
              `alt="{${symbol}}" class="mana-symbol-inline">`
            : match
    );
}

// Server-rendered pages mark mana costs with data-mana="{2}{G}".
document.querySelectorAll('[data-mana]').forEach(element => {
    element.innerHTML = renderManaSymbols(element.dataset.mana);
});


// CARD NAME SEARCH

// Adds Scryfall autocomplete to a text input. Suggestions appear in the
// `suggestions` element; picking one calls onSelect(cardName). onType runs on
// every keystroke (e.g. to hide a previously selected card).
function createCardSearch({ input, suggestions, onSelect, onType = () => {} }) {
    let timer;

    const clear = () => suggestions.replaceChildren();

    input.addEventListener('input', () => {
        clearTimeout(timer);
        onType();

        const query = input.value.trim();

        if (query.length < 2) {
            clear();
            return;
        }

        // Waits until the user pauses typing.
        timer = setTimeout(async () => {
            try {
                const names =
                    await fetchJson(`/cards/autocomplete?q=${encodeURIComponent(query)}`);

                suggestions.replaceChildren(...names.map(name => {
                    const suggestion = document.createElement('button');

                    suggestion.type = 'button';
                    suggestion.className = 'list-group-item list-group-item-action';
                    suggestion.textContent = name;

                    suggestion.addEventListener('click', () => {
                        input.value = name;
                        clear();
                        onSelect(name);
                    });

                    return suggestion;
                }));
            } catch (error) {
                console.error(error);
                clear();
            }
        }, 400);
    });

    // Closes the suggestions when the user clicks anywhere else.
    document.addEventListener('click', event => {
        if (event.target !== input && !suggestions.contains(event.target)) {
            clear();
        }
    });

    return { clear };
}
