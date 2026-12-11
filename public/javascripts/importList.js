// Import forms (views/partials/importFields.ejs).
//
// A chosen .txt/.csv file is read into the paste box, and the list is sent
// with fetch so that if something is wrong (no commander, unreadable list)
// the message shows in the modal and the list doesn't have to be re-entered.
// On success the server answers { redirect }, and the page it names shows
// what was imported.
//
// Forms with data-import-optional (the New Deck modal) submit normally when
// the paste box is empty. data-import-action overrides the form's action
// for imports.

const MAX_IMPORT_FILE_BYTES = 2 * 1024 * 1024;

document.querySelectorAll('[data-import-form]').forEach(form => {
    const list = form.querySelector('[data-import-list]');
    const file = form.querySelector('[data-import-file]');
    const error = form.querySelector('[data-import-error]');
    const submit = form.querySelector('[data-import-submit]');
    const submitLabel = submit.innerHTML;

    const showError = message => {
        error.textContent = message;
        error.classList.remove('d-none');
    };

    const hideError = () => error.classList.add('d-none');

    let wasDisabled = false;

    function setBusy(busy) {
        if (busy) {
            wasDisabled = submit.disabled;
            submit.disabled = true;
            submit.innerHTML =
                '<span class="spinner-border spinner-border-sm me-1" aria-hidden="true"></span>' +
                'Importing...';
        } else {
            submit.disabled = wasDisabled;
            submit.innerHTML = submitLabel;
        }
    }

    file.addEventListener('change', async () => {
        const [chosen] = file.files;

        if (!chosen) {
            return;
        }

        if (chosen.size > MAX_IMPORT_FILE_BYTES) {
            file.value = '';
            showError('That file is too large. Files can be up to 2 MB.');
            return;
        }

        list.value = await chosen.text();
        hideError();
    });

    form.addEventListener('submit', async event => {
        const hasList = list.value.trim() !== '';

        if (!hasList && form.hasAttribute('data-import-optional')) {
            return;
        }

        event.preventDefault();

        if (!hasList) {
            showError('Paste a list or choose a file first.');
            return;
        }

        hideError();
        setBusy(true);

        try {
            // The file input has no name, so only the text fields are sent.
            const response = await fetch(form.dataset.importAction || form.action, {
                method: 'POST',
                headers: { 'Accept': 'application/json' },
                body: new URLSearchParams(new FormData(form))
            });

            if (!response.ok) {
                const message = await response.text();
                throw new Error(message || 'The import failed. Please try again.');
            }

            const { redirect } = await response.json();
            window.location.assign(redirect);
        } catch (importError) {
            console.error(importError);

            showError(
                importError instanceof TypeError
                    ? "Couldn't reach the server. Check your connection and try again."
                    : importError.message
            );

            setBusy(false);
        }
    });

    form.closest('.modal')?.addEventListener('hidden.bs.modal', () => {
        list.value = '';
        file.value = '';
        hideError();
    });
});
