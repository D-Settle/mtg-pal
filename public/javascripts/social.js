// Like and Follow buttons (deck page, profiles). Each is a small form that
// works without JavaScript; this sends it in the background instead and
// updates the button and its count in place. Needs flash.js (showFlash).
//
// <form class="social-toggle" data-url="/decks/ID/like" data-active="false"
//       data-count-target="#likeCount" data-label-on="Liked" data-label-off="Like">
//   <button aria-pressed="false">… <span data-label>Like</span> …</button>
// </form>

document.querySelectorAll('form.social-toggle').forEach(form => {
    const button = form.querySelector('button');
    const label = form.querySelector('[data-label]');
    const count = document.querySelector(form.dataset.countTarget);

    const show = active => {
        form.dataset.active = String(active);
        form.action = form.dataset.url + (active ? '?_method=DELETE' : '');
        button.setAttribute('aria-pressed', String(active));

        if (label) {
            label.textContent = active ? form.dataset.labelOn : form.dataset.labelOff;
        }
    };

    form.addEventListener('submit', async event => {
        event.preventDefault();

        if (button.disabled) {
            return;
        }

        const wasActive = form.dataset.active === 'true';
        button.disabled = true;

        try {
            const response = await fetch(form.dataset.url, {
                method: wasActive ? 'DELETE' : 'POST',
                headers: { Accept: 'application/json' }
            });

            if (!response.ok) {
                throw new Error(await response.text() || 'Something went wrong.');
            }

            const result = await response.json();
            show(result.active);

            // A count can carry its noun: data-singular="follower" data-plural="followers".
            if (count) {
                const noun = result.count === 1 ? count.dataset.singular : count.dataset.plural;
                count.textContent = noun ? `${result.count} ${noun}` : result.count;
            }
        } catch (error) {
            showFlash(error.message || 'Something went wrong.');
        } finally {
            button.disabled = false;
        }
    });
});
