// Card conditions, from best to worst, and how each affects price.
//
// cardKingdom: the matching column in Card Kingdom's price list, which
//   prices each condition separately (NM, EX, VG, G). Card Kingdom doesn't
//   list damaged cards.
// estimate: share of the Near Mint price used when a store has no price
//   for the condition. TCGplayer's prices (via Scryfall) are Near Mint only,
//   so its played-card prices are always estimates.
//
// The browser keeps its own copy of the codes and labels in
// public/javascripts/cardDisplay.js (CONDITIONS).

const CONDITIONS = [
    { code: 'NM', label: 'Near Mint', cardKingdom: 'nm', estimate: 1 },
    { code: 'LP', label: 'Lightly Played', cardKingdom: 'ex', estimate: 0.85 },
    { code: 'MP', label: 'Moderately Played', cardKingdom: 'vg', estimate: 0.7 },
    { code: 'HP', label: 'Heavily Played', cardKingdom: 'g', estimate: 0.5 },
    { code: 'DMG', label: 'Damaged', cardKingdom: null, estimate: 0.3 }
];

const CONDITION_CODES = CONDITIONS.map(condition => condition.code);

const DEFAULT_CONDITION = 'NM';

const findCondition = code =>
    CONDITIONS.find(condition => condition.code === code);

// Reads a condition as other sites write it ("Near Mint", "NM", "near_mint",
// "Lightly Played", "Excellent", "Good (Lightly Played)", "Poor", ...).
// Returns a condition code, or null when the text isn't recognized.
function parseCondition(text) {
    const value = String(text || '').toLowerCase().replace(/[^a-z]/g, '');

    if (!value) {
        return null;
    }

    // "Good (Lightly Played)" and similar: the played grade is what counts.
    if (/lightlyplayed|^lp$|^ex$|excellent|^sp$|slightlyplayed/.test(value)) return 'LP';
    if (/moderatelyplayed|^mp$|^vg$|verygood/.test(value)) return 'MP';
    if (/heavilyplayed|^hp$|^good$|^g$|^played$|^pl$/.test(value)) return 'HP';
    if (/damaged|^dmg$|^d$|^poor$|^po$/.test(value)) return 'DMG';
    if (/nearmint|^nm$|^mint$|^m$|nmm/.test(value)) return 'NM';

    return null;
}


module.exports = {
    CONDITIONS,
    CONDITION_CODES,
    DEFAULT_CONDITION,
    findCondition,
    parseCondition
};
