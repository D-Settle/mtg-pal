// Dice roller on the life tracker (views/life/diceModal.ejs).
//
// Pick the sides (d4 to d100, or any number from 2 to 1000) and how many
// dice (1 to 20), then Roll. Each die tumbles in 3D and lands on its
// result: a d6 is a real cube with pips; other dice are their usual shape
// (triangle d4, diamond d8, ...) spinning while the number changes. The
// rolls use the browser's secure random numbers, so every side is equally
// likely. The last choice is remembered in this browser.

(() => {
    const form = document.getElementById('diceForm');

    if (!form) {
        return;
    }

    const STORAGE_KEY = 'mtgpal.dice.v1';
    const MIN_SIDES = 2;
    const MAX_SIDES = 1000;
    const MAX_DICE = 20;
    const ROLL_MS = 1100;

    const stage = document.getElementById('diceStage');
    const result = document.getElementById('diceResult');
    const customInput = document.getElementById('diceCustomSides');
    const countInput = document.getElementById('diceCount');
    const rollButton = document.getElementById('diceRoll');
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

    let rolling = false;


    // A fair roll from 1 to sides. Random numbers past the last full set of
    // sides are thrown away, so no side comes up more often than another.
    function rollDie(sides) {
        const limit = Math.floor(0x100000000 / sides) * sides;
        const buffer = new Uint32Array(1);

        do {
            crypto.getRandomValues(buffer);
        } while (buffer[0] >= limit);

        return (buffer[0] % sides) + 1;
    }

    const randomInt = max => Math.floor(Math.random() * max);


    // THE CHOICE: sides and how many

    function chosenSides() {
        const custom = customInput.value.trim();

        if (custom) {
            const sides = Number(custom);
            return Number.isInteger(sides) && sides >= MIN_SIDES && sides <= MAX_SIDES ? sides : null;
        }

        return Number(form.elements.diceSides.value);
    }

    function chosenCount() {
        const count = Number(countInput.value);
        return Number.isInteger(count) && count >= 1 && count <= MAX_DICE ? count : null;
    }

    function remember() {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify({
                sides: chosenSides(),
                custom: Boolean(customInput.value.trim()),
                count: chosenCount()
            }));
        } catch {
            // Private browsing: just don't remember.
        }
    }

    function restore() {
        try {
            const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
            const preset = saved && form.querySelector(`input[name="diceSides"][value="${Number(saved.sides)}"]`);

            if (saved?.custom && saved.sides) {
                customInput.value = saved.sides;
                form.querySelectorAll('input[name="diceSides"]').forEach(input => {
                    input.checked = false;
                });
            } else if (preset) {
                preset.checked = true;
            }

            if (saved?.count) {
                countInput.value = saved.count;
            }
        } catch {
            // Nothing saved yet.
        }
    }

    // Typing other sides unpicks the presets; picking a preset clears it.
    customInput.addEventListener('input', () => {
        if (customInput.value.trim()) {
            form.querySelectorAll('input[name="diceSides"]').forEach(input => {
                input.checked = false;
            });
        }
    });

    form.addEventListener('change', event => {
        if (event.target.name === 'diceSides') {
            customInput.value = '';
        }
    });

    form.querySelectorAll('[data-dice-count]').forEach(button => {
        button.addEventListener('click', () => {
            const count = (chosenCount() || 1) + Number(button.dataset.diceCount);
            countInput.value = Math.min(Math.max(count, 1), MAX_DICE);
        });
    });


    // DRAWING THE DICE

    // Where the pips go on a d6 face (cells of a 3×3 grid, 0 to 8).
    const PIPS = { 1: [4], 2: [2, 6], 3: [2, 4, 6], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] };

    // Each face's place on the cube, and the turn that brings it to the
    // front. Opposite faces add up to 7, like a real die.
    const FACES = {
        1: { place: 'translateZ(var(--half))', show: [0, 0] },
        6: { place: 'rotateY(180deg) translateZ(var(--half))', show: [0, 180] },
        3: { place: 'rotateY(90deg) translateZ(var(--half))', show: [0, -90] },
        4: { place: 'rotateY(-90deg) translateZ(var(--half))', show: [0, 90] },
        2: { place: 'rotateX(90deg) translateZ(var(--half))', show: [-90, 0] },
        5: { place: 'rotateX(-90deg) translateZ(var(--half))', show: [90, 0] }
    };

    function cube() {
        const element = document.createElement('div');
        element.className = 'die-cube';

        Object.entries(FACES).forEach(([value, face]) => {
            const side = document.createElement('div');
            side.className = 'die-cube-face';
            side.style.transform = face.place;

            for (let cell = 0; cell < 9; cell++) {
                const pip = document.createElement('span');
                if (PIPS[value].includes(cell)) {
                    pip.className = 'die-pip';
                }
                side.append(pip);
            }

            element.append(side);
        });

        return element;
    }

    // Outlines (in a 100×100 box) for dice that aren't cubes, and where the
    // number sits (the d4's is lower, in the wide part of the triangle).
    const SHAPES = {
        2: { outline: '<circle cx="50" cy="50" r="45"/>' },
        4: { outline: '<polygon points="50,5 96,88 4,88"/>', numberY: 62 },
        8: { outline: '<polygon points="50,3 96,50 50,97 4,50"/>', lines: '<polyline points="4,50 96,50"/>' },
        10: { outline: '<polygon points="50,3 96,44 50,97 4,44"/>', lines: '<polyline points="4,44 50,58 96,44"/><polyline points="50,58 50,97"/>' },
        12: { outline: '<polygon points="50,3 97,37 79,94 21,94 3,37"/>', lines: '<polygon points="50,22 74,40 65,70 35,70 26,40"/>' },
        20: { outline: '<polygon points="50,3 93,27 93,73 50,97 7,73 7,27"/>', lines: '<polygon points="50,20 80,70 20,70"/>' }
    };

    function flatDie(sides) {
        const shape = SHAPES[sides] || { outline: '<rect x="6" y="6" width="88" height="88" rx="18"/>' };
        const element = document.createElement('div');
        element.className = 'die-flat';
        element.innerHTML = `
            <svg viewBox="0 0 100 100" aria-hidden="true">
                <g class="die-outline">${shape.outline}</g>
                <g class="die-lines">${shape.lines || ''}</g>
            </svg>
            <span class="die-number"></span>`;
        element.querySelector('.die-number').style.top = `${shape.numberY || 50}%`;
        return element;
    }

    // A die on the stage.
    function makeDie(sides) {
        const holder = document.createElement('div');
        holder.className = 'die';
        holder.dataset.sides = sides;
        holder.append(sides === 6 ? cube() : flatDie(sides));
        return holder;
    }

    function showNumber(die, value) {
        const number = die.querySelector('.die-number');
        if (number) {
            number.textContent = value;
            number.dataset.digits = String(value).length;
        }
    }


    // ROLLING

    // Tumbles one die and lands it on value. Returns when it has landed.
    function animate(die, sides, value, delay) {
        const finalSpin = [360 * (2 + randomInt(2)), 360 * (2 + randomInt(2))];
        const tilt = 90 * randomInt(4);
        const timing = { duration: ROLL_MS, delay, easing: 'cubic-bezier(0.2, 0.7, 0.25, 1)', fill: 'both' };

        // The whole die: tossed up, then bouncing to a stop.
        die.animate([
            { transform: 'translateY(-30px) scale(0.85)' },
            { transform: 'translateY(-40px) scale(0.9)', offset: 0.15 },
            { transform: 'translateY(0) scale(1)', offset: 0.6 },
            { transform: 'translateY(-14px) scale(1)', offset: 0.75 },
            { transform: 'translateY(0) scale(1)' }
        ], timing);

        if (sides === 6) {
            const [x, y] = FACES[value].show;
            const end = `rotateZ(${tilt}deg) rotateX(${x + finalSpin[0]}deg) rotateY(${y + finalSpin[1]}deg)`;
            const start = `rotateZ(${randomInt(360)}deg) rotateX(${randomInt(360)}deg) rotateY(${randomInt(360)}deg)`;
            return die.querySelector('.die-cube').animate([{ transform: start }, { transform: end }], timing).finished;
        }

        // Other dice spin in 3D, showing random numbers, then settle face-on.
        const shape = die.querySelector('.die-flat');
        const shuffle = setInterval(() => showNumber(die, rollDie(sides)), 70);
        // They spin flat and wobble in 3D, never turning edge-on (a flat
        // shape seen from the side would vanish).
        const turn = (randomInt(2) ? 1 : -1) * (540 + randomInt(4) * 90);
        const lean = (randomInt(2) ? 1 : -1);
        const spin = shape.animate([
            { transform: `rotateZ(${turn}deg) rotateX(${45 * lean}deg) rotateY(${-40 * lean}deg)` },
            { transform: `rotateZ(${turn * 0.5}deg) rotateX(${-40 * lean}deg) rotateY(${35 * lean}deg)`, offset: 0.35 },
            { transform: `rotateZ(${turn * 0.15}deg) rotateX(${20 * lean}deg) rotateY(${-15 * lean}deg)`, offset: 0.7 },
            { transform: 'rotateZ(0deg) rotateX(0deg) rotateY(0deg)' }
        ], timing);

        // The number stops changing just before the die settles.
        setTimeout(() => {
            clearInterval(shuffle);
            showNumber(die, value);
        }, delay + ROLL_MS * 0.8);

        return spin.finished.finally(() => {
            clearInterval(shuffle);
            showNumber(die, value);
        });
    }

    function describe(sides, values) {
        const total = values.reduce((sum, value) => sum + value, 0);
        const name = `${values.length}d${sides}`;

        result.replaceChildren();

        const big = document.createElement('div');
        big.className = 'dice-total';
        big.textContent = total;

        const detail = document.createElement('div');
        detail.className = 'dice-detail';
        detail.textContent = values.length === 1
            ? `Rolled a d${sides}`
            : `${name}: ${values.join(' + ')}`;

        if (values.length > 1) {
            const label = document.createElement('span');
            label.className = 'dice-total-label';
            label.textContent = 'Total';
            big.prepend(label);
        }

        result.append(big, detail);
    }

    function showError(message) {
        result.replaceChildren();
        const error = document.createElement('div');
        error.className = 'text-danger small';
        error.textContent = message;
        result.append(error);
    }

    form.addEventListener('submit', async event => {
        event.preventDefault();

        if (rolling) {
            return;
        }

        const sides = chosenSides();
        const count = chosenCount();

        if (!sides) {
            showError(`Sides must be a whole number from ${MIN_SIDES} to ${MAX_SIDES}.`);
            customInput.focus();
            return;
        }

        if (!count) {
            showError(`Roll 1 to ${MAX_DICE} dice at a time.`);
            countInput.focus();
            return;
        }

        remember();

        const values = Array.from({ length: count }, () => rollDie(sides));
        const dice = values.map(() => makeDie(sides));
        // Smaller dice when there are many.
        stage.style.setProperty('--die', `${count <= 4 ? 64 : count <= 8 ? 54 : count <= 12 ? 46 : 40}px`);
        stage.replaceChildren(...dice);
        result.replaceChildren();

        if (reduceMotion.matches) {
            // No tumbling: each cube just shows its result face.
            dice.forEach((die, index) => {
                const cubeElement = die.querySelector('.die-cube');
                if (cubeElement) {
                    const [x, y] = FACES[values[index]].show;
                    cubeElement.style.transform = `rotateX(${x}deg) rotateY(${y}deg)`;
                }
            });
        } else {
            rolling = true;
            rollButton.disabled = true;

            // Many dice land one after another, but the whole roll stays quick.
            const stagger = Math.min(70, 500 / count);
            await Promise.all(dice.map((die, index) =>
                animate(die, sides, values[index], index * stagger).catch(() => {})));

            rolling = false;
            rollButton.disabled = false;
        }

        dice.forEach((die, index) => {
            showNumber(die, values[index]);

            // A natural 20 or a 1 on a d20 stands out.
            die.classList.toggle('is-best', sides === 20 && values[index] === 20);
            die.classList.toggle('is-worst', sides === 20 && values[index] === 1);
        });

        describe(sides, values);
        rollButton.textContent = 'Roll Again';
    });

    // Opening the roller: the last choice, ready to roll.
    document.getElementById('lifeDiceModal').addEventListener('shown.bs.modal', () => {
        rollButton.focus();
    });

    restore();
})();
