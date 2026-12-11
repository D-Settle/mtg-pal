const express = require('express');
const passport = require('passport');
const User = require('../models/user');
const { storeReturnTo, safeReturnTo } = require('../middleware');

const router = express.Router();

const USERNAME_PATTERN = /^[a-zA-Z0-9_-]{3,30}$/;

const USER_FACING_AUTH_ERRORS = [
    'UserExistsError',
    'MissingUsernameError',
    'MissingPasswordError'
];


// Shows the registration form.
router.get('/register', (req, res) => {
    if (req.isAuthenticated()) {
        return res.redirect('/cards');
    }

    res.render('users/register', { username: '', email: '' });
});


// Creates a new account and signs the user in.
router.post('/register', async (req, res, next) => {
    const username = (req.body.username || '').trim();
    const email = (req.body.email || '').trim();
    const password = req.body.password || '';
    const confirmPassword = req.body.confirmPassword || '';

    const renderWithError = message => {
        res.locals.error = [message];
        res.status(400).render('users/register', { username, email });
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

        const user = new User({ username, email });
        const registeredUser = await User.register(user, password);

        req.login(registeredUser, error => {
            if (error) {
                return next(error);
            }

            req.flash('success', `Welcome to MTG Pal, ${registeredUser.username}!`);
            res.redirect('/cards');
        });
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
router.get('/login', (req, res) => {
    if (req.isAuthenticated()) {
        return res.redirect('/cards');
    }

    res.render('users/login');
});


// Signs a user in with their username (or email) and password.
router.post(
    '/login',
    storeReturnTo,
    passport.authenticate('local', {
        failureFlash: true,
        failureRedirect: '/login'
    }),
    (req, res) => {
        req.flash('success', `Welcome back, ${req.user.username}!`);
        res.redirect(safeReturnTo(res.locals.returnTo));
    }
);


// Signs the current user out.
router.post('/logout', (req, res, next) => {
    req.logout(error => {
        if (error) {
            return next(error);
        }

        req.flash('success', 'You have been signed out.');
        res.redirect('/');
    });
});


module.exports = router;
