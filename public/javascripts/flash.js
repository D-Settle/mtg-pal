// Closes success and error messages (views/partials/flash.ejs) after a few
// seconds. Hovering or focusing a message keeps it open until the pointer or
// focus leaves. Also lets page scripts show a message (showFlash), and asks
// before submitting any form with data-confirm="question". Loaded on every
// page, after Bootstrap.

const FLASH_SECONDS = 5;

function autohideFlash(alert) {
    let timer = null;

    const start = () => {
        clearTimeout(timer);
        timer = setTimeout(
            () => bootstrap.Alert.getOrCreateInstance(alert).close(),
            FLASH_SECONDS * 1000
        );
    };

    const pause = () => clearTimeout(timer);

    alert.addEventListener('mouseenter', pause);
    alert.addEventListener('mouseleave', start);
    alert.addEventListener('focusin', pause);
    alert.addEventListener('focusout', start);

    start();
}

// Shows a message like the server's, replacing any already showing.
// style: 'success' or 'danger'.
function showFlash(text, style = 'danger') {
    let container = document.querySelector('.flash-messages');

    if (!container) {
        container = document.createElement('div');
        container.className = 'flash-messages';
        document.body.append(container);
    }

    const alert = document.createElement('div');
    alert.className = `alert alert-${style} alert-dismissible fade show shadow`;
    alert.setAttribute('role', style === 'danger' ? 'alert' : 'status');
    alert.textContent = text;

    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'btn-close';
    close.dataset.bsDismiss = 'alert';
    close.setAttribute('aria-label', 'Close');
    alert.append(close);

    container.replaceChildren(alert);
    autohideFlash(alert);
}

document.querySelectorAll('[data-autohide]').forEach(autohideFlash);

// Forms with data-confirm ask first (deleting decks, comments, pictures).
// Also covers buttons outside a form that submit it with form="...".
document.addEventListener('submit', event => {
    const question = event.target.dataset?.confirm;

    if (question && !confirm(question)) {
        event.preventDefault();
    }
});
