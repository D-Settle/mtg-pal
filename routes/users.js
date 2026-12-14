const express = require('express');
const mongoose = require('mongoose');
const passport = require('passport');
const User = require('../models/user');
const { storeReturnTo, safeReturnTo, isLoggedIn } = require('../middleware');
const { accountIds, signIn } = require('../services/accounts');

const router = express.Router();

const USERNAME_PATTERN = /^[a-zA-Z0-9_-]{3,30}$/;

// Matches the User model's email check.
const EMAIL_PATTERN = /^\S+@\S+\.\S+$/;

const USER_FACING_AUTH_ERRORS = [
    'UserExistsError',
    'MissingUsernameError',
    'MissingPasswordError'
];


// Shows the registration form.
// Signed-in users only see it when adding another account (?add=1).
router.get('/register', (req, res) => {
    if (req.isAuthenticated() && !req.query.add) {
        return res.redirect('/cards');
    }

    res.render('users/register', { username: '', email: '', adding: req.isAuthenticated() });
});


// Creates a new account and signs the user in.
router.post('/register', async (req, res, next) => {
    const username = (req.body.username || '').trim();
    const email = (req.body.email || '').trim();
    const password = req.body.password || '';
    const confirmPassword = req.body.confirmPassword || '';

    const renderWithError = message => {
        res.locals.error = [message];
        res.status(400).render('users/register', {
            username,
            email,
            adding: req.isAuthenticated()
        });
    };

    if (!USERNAME_PATTERN.test(username)) {
        return renderWithError(
            'Username must be 3–30 characters: letters, numbers, - or _.'
        );
    }

    if (password.length < 8) {
        return renderWithError('Password must be at least 8 characters.');
    }

    if (password !== confirmPassword) {
        return renderWithError('Passwords do not match.');
    }

    try {
        // Checked first because sign-in by email makes passport-local-mongoose
        // treat a matching email as a taken username.
        if (await User.exists({ email: email.toLowerCase() })) {
            return renderWithError('An account with that email already exists.');
        }

        // The username is stored in lower case; keep how it was typed to show.
        const user = new User({ username, displayName: username, email });
        const registeredUser = await User.register(user, password);

        await signIn(req, registeredUser);
        req.flash('success', `Welcome to MTG Pal, ${registeredUser.name}!`);
        res.redirect('/cards');
    } catch (error) {
        if (error.code === 11000 && error.keyPattern?.email) {
            return renderWithError('An account with that email already exists.');
        }

        if (error.code === 11000 && error.keyPattern?.username) {
            return renderWithError('That username is already taken.');
        }

        if (error.name === 'ValidationError') {
            return renderWithError(
                Object.values(error.errors)
                    .map(validationError => validationError.message)
                    .join(' ')
            );
        }

        // Errors from passport-local-mongoose that are safe to show.
        if (USER_FACING_AUTH_ERRORS.includes(error.name)) {
            return renderWithError(error.message);
        }

        next(error);
    }
});


// Shows the login form.
// Signed-in users only see it when adding another account (?add=1).
router.get('/login', (req, res) => {
    if (req.isAuthenticated() && !req.query.add) {
        return res.redirect('/cards');
    }

    res.render('users/login', { adding: req.isAuthenticated() });
});


// Signs a user in with their username (or email) and password. When someone
// is already signed in, the new account is added alongside theirs.
router.post('/login', storeReturnTo, (req, res, next) => {
    passport.authenticate('local', async (error, user, info) => {
        if (error) {
            return next(error);
        }

        if (!user) {
            req.flash('error', info?.message || 'Incorrect username or password.');
            return res.redirect(req.isAuthenticated() ? '/login?add=1' : '/login');
        }

        try {
            await signIn(req, user);
        } catch (signInError) {
            return next(signInError);
        }

        req.flash('success', `Welcome back, ${user.name}!`);
        res.redirect(safeReturnTo(res.locals.returnTo));
    })(req, res, next);
});


// Switches to another account already signed in on this device.
router.post('/accounts/:id/switch', isLoggedIn, async (req, res, next) => {
    const id = req.params.id;

    if (id === String(req.user._id)) {
        return res.redirect('/cards');
    }

    if (!accountIds(req).includes(id)) {
        req.flash('error', 'That account is not signed in on this device.');
        return res.redirect('/cards');
    }

    try {
        const user = await User.findById(id);

        if (!user) {
            req.session.accounts = accountIds(req).filter(accountId => accountId !== id);
            req.flash('error', 'That account no longer exists.');
            return res.redirect('/cards');
        }

        await signIn(req, user);
        req.flash('success', `Switched to ${user.name}.`);
        res.redirect('/cards');
    } catch (error) {
        next(error);
    }
});


// ACCOUNT SETTINGS
// Username, email, and password. Changing the username, the email, or the
// password needs the current password, so someone at a computer you left
// signed in can't take over the account. Changing only the capitalization
// of the username doesn't.

router.get('/account', isLoggedIn, (req, res) => {
    renderAccount(res);
});

// Changes the username (including its capitalization) and email.
router.post('/account/profile', isLoggedIn, async (req, res, next) => {
    const user = req.user;
    const username = (req.body.username || '').trim();
    const email = (req.body.email || '').trim().toLowerCase();

    const fail = message => {
        res.locals.error = [message];
        renderAccount(res, 400, { username, email });
    };

    if (!USERNAME_PATTERN.test(username)) {
        return fail('Username must be 3–30 characters: letters, numbers, - or _.');
    }

    if (!EMAIL_PATTERN.test(email)) {
        return fail('Please enter a valid email address.');
    }

    const oldUsername = user.username;
    const usernameChanged = username.toLowerCase() !== oldUsername;
    const nameChanged = username !== user.name;
    const emailChanged = email !== user.email;

    if (!nameChanged && !emailChanged) {
        req.flash('success', 'Nothing to change.');
        return res.redirect('/account');
    }

    try {
        if (usernameChanged || emailChanged) {
            const problem = await checkCurrentPassword(user, req.body.currentPassword);

            if (problem) {
                return fail(problem);
            }
        }

        if (usernameChanged && await User.exists({ username: username.toLowerCase() })) {
            return fail('That username is already taken.');
        }

        if (emailChanged && await User.exists({ email, _id: { $ne: user._id } })) {
            return fail('An account with that email already exists.');
        }

        user.username = username.toLowerCase();
        user.displayName = username;
        user.email = email;
        await user.save();

        const changes = [
            nameChanged ? `username to ${username}` : null,
            emailChanged ? `email to ${email}` : null
        ].filter(Boolean);

        const message = `Changed your ${changes.join(' and ')}.`;

        if (!usernameChanged) {
            req.flash('success', message);
            return res.redirect('/account');
        }

        // Sessions are saved by username, so sign out every other device
        // still using the old one (otherwise whoever registers the old name
        // next could land in this account), and sign this one in again.
        await endOtherSessions(req, oldUsername);
        await signIn(req, user);

        req.flash('success', `${message} Other devices were signed out.`);
        res.redirect('/account');
    } catch (error) {
        if (error.code === 11000 && error.keyPattern?.email) {
            return fail('An account with that email already exists.');
        }

        if (error.code === 11000 && error.keyPattern?.username) {
            return fail('That username is already taken.');
        }

        if (error.name === 'ValidationError') {
            return fail(Object.values(error.errors).map(e => e.message).join(' '));
        }

        next(error);
    }
});

// Changes the password and signs out every other device.
router.post('/account/password', isLoggedIn, async (req, res, next) => {
    const newPassword = req.body.newPassword || '';

    const fail = message => {
        res.locals.error = [message];
        renderAccount(res, 400);
    };

    if (newPassword.length < 8) {
        return fail('Your new password must be at least 8 characters.');
    }

    if (newPassword !== (req.body.confirmPassword || '')) {
        return fail('The new passwords do not match.');
    }

    try {
        const problem = await checkCurrentPassword(req.user, req.body.currentPassword);

        if (problem) {
            return fail(problem);
        }

        await req.user.setPassword(newPassword);
        await req.user.save();
        await endOtherSessions(req, req.user.username);

        req.flash('success', 'Your password was changed. Other devices were signed out.');
        res.redirect('/account');
    } catch (error) {
        next(error);
    }
});

function renderAccount(res, status = 200, values = {}) {
    const user = res.locals.currentUser;

    res.status(status).render('users/account', {
        username: values.username ?? user.name,
        email: values.email ?? user.email
    });
}

// Null if the password is the user's current one, otherwise what's wrong.
// Failed attempts count toward the account's sign-in lockout.
async function checkCurrentPassword(user, password) {
    if (!password) {
        return 'Enter your current password to make this change.';
    }

    const { user: authenticated, error } = await user.authenticate(password);

    if (authenticated) {
        return null;
    }

    return error?.name === 'IncorrectPasswordError' || !error?.message
        ? 'Your current password is incorrect.'
        : error.message;
}

// Deletes every saved login session for this account except the current
// one: sessions signed in as the username, and sessions where it was added
// as another account (Add Other Account), so they can't switch back to it.
// Sessions are stored as JSON text by connect-mongo; usernames are only
// letters, numbers, - and _, and ids are hex, so both are safe in a pattern.
async function endOtherSessions(req, username) {
    await mongoose.connection.db.collection('sessions').deleteMany({
        _id: { $ne: req.sessionID },
        $or: [
            { session: { $regex: `"passport":\\{"user":"${username}"\\}` } },
            { session: { $regex: `"accounts":\\[[^\\]]*"${req.user._id}"` } }
        ]
    });
}


// Signs out of every account signed in on this device.
router.post('/logout', (req, res, next) => {
    const signedInCount = accountIds(req).length;

    req.logout(error => {
        if (error) {
            return next(error);
        }

        req.flash(
            'success',
            signedInCount > 1
                ? 'You have been signed out of all accounts.'
                : 'You have been signed out.'
        );
        res.redirect('/');
    });
});


module.exports = router;
