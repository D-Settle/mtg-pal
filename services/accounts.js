// Accounts signed in on this device, so the navbar menu can switch between
// them (Add Other Account). The session keeps their user ids as strings;
// the current user is always one of them. Signing out signs out of all.

const User = require('../models/user');

function accountIds(req) {
    return Array.isArray(req.session?.accounts) ? req.session.accounts : [];
}

// Signs a user in while keeping the other accounts already signed in on this
// device. Passport starts a fresh session on sign-in, which would drop them.
function signIn(req, user) {
    const kept = req.user
        ? [...accountIds(req), String(req.user._id)]
        : [];
    const accounts = [...new Set([...kept, String(user._id)])];

    return new Promise((resolve, reject) => {
        req.login(user, error => {
            if (error) {
                return reject(error);
            }

            req.session.accounts = accounts;
            req.session.save(saveError => (saveError ? reject(saveError) : resolve()));
        });
    });
}

// The other signed-in accounts, in the order they were added, for the menu.
async function otherAccounts(req) {
    if (!req.user) {
        return [];
    }

    const ids = accountIds(req).filter(id => id !== String(req.user._id));

    if (!ids.length) {
        return [];
    }

    const users = await User.find(
        { _id: { $in: ids } },
        'username displayName avatarUpdatedAt'
    );

    // Accounts deleted since they were added are left out.
    return ids
        .map(id => users.find(user => String(user._id) === id))
        .filter(Boolean);
}

module.exports = { accountIds, signIn, otherAccounts };
