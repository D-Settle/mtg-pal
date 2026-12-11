// Requires a signed-in user. Page requests are sent to the login page
// (and returned to the page they wanted afterward); other requests,
// such as AJAX calls, get a 401 response.
module.exports.isLoggedIn = (req, res, next) => {
    if (req.isAuthenticated()) {
        return next();
    }

    if (req.method === 'GET' && req.accepts('html')) {
        req.session.returnTo = req.originalUrl;
        req.flash('error', 'Please sign in to continue.');
        return res.redirect('/login');
    }

    res.status(401).send('Please sign in.');
};

// Passport clears the session when a user signs in, so the page they were
// trying to reach is copied to res.locals before authentication runs.
module.exports.storeReturnTo = (req, res, next) => {
    if (req.session.returnTo) {
        res.locals.returnTo = req.session.returnTo;
    }

    next();
};

// Only allows redirects to paths on this site.
module.exports.safeReturnTo = returnTo => {
    if (
        typeof returnTo === 'string' &&
        returnTo.startsWith('/') &&
        !returnTo.startsWith('//')
    ) {
        return returnTo;
    }

    return '/cards';
};
