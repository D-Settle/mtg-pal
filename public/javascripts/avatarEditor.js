// Profile picture editor (views/users/avatarModal.ejs). The chosen image
// shows inside a circle; drag to position it and use the slider (or the
// mouse wheel) to zoom. Saving crops it to a 256px square JPEG here in the
// browser, so only that small picture is uploaded; it's shown as a circle
// everywhere.

(() => {
    const byId = id => document.getElementById(id);

    const modal = byId('avatarModal');
    const form = byId('avatarForm');
    const fileInput = byId('avatarFile');
    const editor = byId('avatarEditor');
    const canvas = byId('avatarCanvas');
    const controls = byId('avatarControls');
    const zoomInput = byId('avatarZoom');
    const saveButton = byId('avatarSave');
    const errorBox = byId('avatarError');
    const context = canvas.getContext('2d');

    // The canvas is drawn at 2x its on-screen size so it stays sharp.
    const SIZE = canvas.width;
    const OUTPUT_SIZE = 256;
    const MAX_FILE_BYTES = 15 * 1024 * 1024;
    const BACKGROUND = '#212529';

    // The loaded image, the scale that just covers the circle, and where the
    // image's center sits on the canvas.
    let image = null;
    let coverScale = 1;
    let center = { x: SIZE / 2, y: SIZE / 2 };

    const scale = () => coverScale * Number(zoomInput.value);

    function showError(message) {
        errorBox.textContent = message;
        errorBox.classList.toggle('d-none', !message);
    }

    // Keeps the image covering the whole circle (no empty edges).
    function clampCenter() {
        const halfWidth = (image.naturalWidth * scale()) / 2;
        const halfHeight = (image.naturalHeight * scale()) / 2;

        center.x = Math.min(Math.max(center.x, SIZE - halfWidth), halfWidth);
        center.y = Math.min(Math.max(center.y, SIZE - halfHeight), halfHeight);
    }

    // Draws the image at `size` pixels square, as it's positioned on the
    // editor canvas.
    function drawImage(target, size) {
        const ratio = size / SIZE;
        const width = image.naturalWidth * scale() * ratio;
        const height = image.naturalHeight * scale() * ratio;

        target.fillStyle = BACKGROUND;
        target.fillRect(0, 0, size, size);
        target.drawImage(
            image,
            center.x * ratio - width / 2,
            center.y * ratio - height / 2,
            width,
            height
        );
    }

    // The editor: the image, darkened outside the circle, with its outline.
    function render() {
        drawImage(context, SIZE);

        context.fillStyle = 'rgba(0, 0, 0, 0.6)';
        context.beginPath();
        context.rect(0, 0, SIZE, SIZE);
        context.arc(SIZE / 2, SIZE / 2, SIZE / 2 - 2, 0, Math.PI * 2, true);
        context.fill('evenodd');

        context.strokeStyle = 'rgba(255, 255, 255, 0.8)';
        context.lineWidth = 3;
        context.beginPath();
        context.arc(SIZE / 2, SIZE / 2, SIZE / 2 - 2, 0, Math.PI * 2);
        context.stroke();
    }

    function reset() {
        image = null;
        fileInput.value = '';
        zoomInput.value = 1;
        editor.classList.add('d-none');
        controls.classList.add('d-none');
        saveButton.disabled = true;
        showError('');
    }

    fileInput.addEventListener('change', () => {
        const file = fileInput.files[0];
        showError('');

        if (!file) {
            return;
        }

        if (file.size > MAX_FILE_BYTES) {
            showError('That image is over 15 MB. Please choose a smaller one.');
            return;
        }

        const url = URL.createObjectURL(file);
        const loaded = new Image();

        loaded.onload = () => {
            URL.revokeObjectURL(url);

            image = loaded;
            coverScale = Math.max(SIZE / image.naturalWidth, SIZE / image.naturalHeight);
            center = { x: SIZE / 2, y: SIZE / 2 };
            zoomInput.value = 1;

            editor.classList.remove('d-none');
            controls.classList.remove('d-none');
            saveButton.disabled = false;
            render();
        };

        loaded.onerror = () => {
            URL.revokeObjectURL(url);
            reset();
            showError(
                "That file couldn't be opened as an image. Try a JPEG or PNG " +
                '(iPhone HEIC photos may need converting first).'
            );
        };

        loaded.src = url;
    });

    // Zooming keeps the point at the middle of the circle in place.
    function setZoom(value) {
        if (!image) {
            return;
        }

        const before = scale();
        zoomInput.value = Math.min(Math.max(value, zoomInput.min), zoomInput.max);
        const change = scale() / before;

        center.x = SIZE / 2 + (center.x - SIZE / 2) * change;
        center.y = SIZE / 2 + (center.y - SIZE / 2) * change;
        clampCenter();
        render();
    }

    zoomInput.addEventListener('input', () => setZoom(Number(zoomInput.value)));

    canvas.addEventListener('wheel', event => {
        if (!image) {
            return;
        }

        event.preventDefault();
        setZoom(Number(zoomInput.value) - event.deltaY * 0.002);
    }, { passive: false });

    // Dragging moves the image.
    let drag = null;

    canvas.addEventListener('pointerdown', event => {
        if (!image) {
            return;
        }

        canvas.setPointerCapture(event.pointerId);
        drag = { x: event.clientX, y: event.clientY };
    });

    canvas.addEventListener('pointermove', event => {
        if (!drag) {
            return;
        }

        // Screen pixels to canvas pixels.
        const ratio = SIZE / canvas.getBoundingClientRect().width;

        center.x += (event.clientX - drag.x) * ratio;
        center.y += (event.clientY - drag.y) * ratio;
        drag = { x: event.clientX, y: event.clientY };

        clampCenter();
        render();
    });

    const endDrag = () => { drag = null; };
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);

    // Saving: crop to a small JPEG and send it with the form.
    form.addEventListener('submit', event => {
        if (!image) {
            event.preventDefault();
            return;
        }

        const output = document.createElement('canvas');
        output.width = OUTPUT_SIZE;
        output.height = OUTPUT_SIZE;
        drawImage(output.getContext('2d'), OUTPUT_SIZE);

        byId('avatarData').value = output.toDataURL('image/jpeg', 0.88);
        saveButton.disabled = true;
        saveButton.textContent = 'Saving...';
    });

    modal.addEventListener('hidden.bs.modal', reset);
})();
