const mongoose = require('mongoose');

// Wraps an async route handler so a rejected promise is passed to
// Express's error handler instead of crashing the request.
const catchAsync = fn => (req, res, next) =>
    Promise.resolve(fn(req, res, next)).catch(next);

// Creates an Error carrying the HTTP status the error handler should send.
function httpError(statusCode, message) {
    const error = new Error(message);
    error.statusCode = statusCode;
    return error;
}

// Finds a document by id that belongs to `ownerId`. Another user's document
// is reported as not found. `label` names the thing in error messages.
async function findOwned(Model, id, ownerId, label) {
    if (!mongoose.isValidObjectId(id)) {
        throw httpError(400, `Invalid ${label} ID.`);
    }

    const doc = await Model.findOne({ _id: id, owner: ownerId });

    if (!doc) {
        throw httpError(404, `${label.charAt(0).toUpperCase()}${label.slice(1)} not found.`);
    }

    return doc;
}

// Parses a submitted quantity, which must be a whole number of at least 1.
function parseQuantity(value) {
    const quantity = Number(value);

    if (!Number.isInteger(quantity) || quantity < 1) {
        throw httpError(400, 'Quantity must be a whole number of at least 1.');
    }

    return quantity;
}

// How long ago a date was, e.g. "just now", "5 minutes ago", "3 days ago";
// a full date after a year.
function timeAgo(date) {
    const seconds = Math.max(0, (Date.now() - new Date(date).getTime()) / 1000);
    const units = [
        ['year', 365 * 24 * 3600],
        ['month', 30 * 24 * 3600],
        ['week', 7 * 24 * 3600],
        ['day', 24 * 3600],
        ['hour', 3600],
        ['minute', 60]
    ];

    if (seconds < 60) {
        return 'just now';
    }

    if (seconds >= 365 * 24 * 3600) {
        return new Date(date).toLocaleDateString('en-US', {
            month: 'short',
            day: 'numeric',
            year: 'numeric'
        });
    }

    const [unit, size] = units.find(([, unitSeconds]) => seconds >= unitSeconds);
    const count = Math.floor(seconds / size);

    return `${count} ${unit}${count === 1 ? '' : 's'} ago`;
}

module.exports = { catchAsync, httpError, findOwned, parseQuantity, timeAgo };
