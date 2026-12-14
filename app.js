require('dotenv').config();

const express = require('express');
const path = require('path');
const http = require('http');
const mongoose = require('mongoose');
const ejsMate = require('ejs-mate');
const methodOverride = require('method-override');
const session = require('express-session');
const { MongoStore } = require('connect-mongo');
const flash = require('connect-flash');
const passport = require('passport');
const User = require('./models/user');
const { otherAccounts } = require('./services/accounts');
const Card = require('./models/card');
const userRoutes = require('./routes/users');
const cardRoutes = require('./routes/cards');
const deckRoutes = require('./routes/decks');
const profileRoutes = require('./routes/profiles');
const lifeRoutes = require('./routes/life');
const { attachLiveGames } = require('./services/liveSocket');
const { isLoggedIn } = require('./middleware');
const { httpError, timeAgo } = require('./utils');
const { loadCardKingdomPrices } = require('./services/prices');
const { DEFAULT_CONDITION } = require('./services/conditions');

if (!process.env.SESSION_SECRET) {
    throw new Error(
        'SESSION_SECRET is not set. Add a long random string to your .env ' +
        '(and to your hosting environment variables).'
    );
}


// DATABASE

const mongoClientPromise =
    mongoose.connect(process.env.DB_URL)
        .then(connection => connection.connection.getClient());

mongoose.connection.on('error', console.error.bind(console, 'connection error:'));
mongoose.connection.once('open', () => {
    console.log('Database connected');

    // Cards saved before conditions existed are Near Mint. Runs on every
    // start, but only changes cards that have no condition yet.
    Card.updateMany(
        { condition: { $exists: false } },
        { $set: { condition: DEFAULT_CONDITION } }
    )
        .then(result => {
            if (result.modifiedCount) {
                console.log(`Set ${result.modifiedCount} card(s) to Near Mint.`);
            }
        })
        .catch(console.error);
});


// APP SETUP

const app = express();

app.engine('ejs', ejsMate);
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

// Large enough for an imported card list (see services/importer.js).
// A 2 MB file grows when form-encoded, hence 5 MB.
app.use(express.urlencoded({ extended: true, limit: '5mb' }));
app.use(methodOverride('_method'));
app.use(express.static(path.join(__dirname, 'public')));

// Render (and most hosts) sit behind a proxy that handles HTTPS.
// Trusting it lets secure cookies work in production.
app.set('trust proxy', 1);


// SESSIONS AND AUTHENTICATION

// Login sessions are stored in MongoDB so they survive server restarts.
// Live life tracker games (services/liveSocket.js) read the same sessions.
const sessionMiddleware = session({
    name: 'mtgpal.sid',
    secret: process.env.SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    store: MongoStore.create({
        clientPromise: mongoClientPromise,
        // Only rewrite unchanged sessions once a day.
        touchAfter: 24 * 60 * 60
    }),
    cookie: {
        httpOnly: true,
        sameSite: 'lax',
        // Sent only over HTTPS when the request came in over HTTPS.
        secure: 'auto',
        maxAge: 7 * 24 * 60 * 60 * 1000
    }
});

app.use(sessionMiddleware);

app.use(flash());

app.use(passport.initialize());
app.use(passport.session());

passport.use(User.createStrategy());
passport.serializeUser(User.serializeUser());
passport.deserializeUser(User.deserializeUser());

// "5 minutes ago" for comment times in views.
app.locals.timeAgo = timeAgo;

// Makes the current path, signed-in user, and flash messages
// available to all EJS views.
app.use(async (req, res, next) => {
    res.locals.currentPath = req.path;
    res.locals.currentUser = req.user;
    res.locals.success = req.flash('success');
    res.locals.error = req.flash('error');
    res.locals.importProblems = req.flash('importProblems');

    // Other accounts signed in on this device, for the navbar's account menu.
    try {
        res.locals.otherAccounts = await otherAccounts(req);
    } catch (error) {
        return next(error);
    }

    next();
});


// ROUTES

app.get('/', (req, res) => {
    res.render('home');
});

app.use('/', userRoutes);
app.use('/cards', isLoggedIn, cardRoutes);
// Decks are public to view (read-only); deckRoutes requires sign-in for
// everything else.
app.use('/decks', deckRoutes);
app.use('/users', profileRoutes);
app.use('/life', lifeRoutes);

// Anything not matched above is a 404.
app.use((req, res, next) => {
    next(httpError(404, 'Page not found.'));
});

// Centralized error handler: sends the error's status and a readable message.
app.use((err, req, res, next) => {
    console.error(err);

    let statusCode = err.statusCode || 500;
    let message = err.message;

    if (err.name === 'ValidationError') {
        statusCode = 400;
        message = Object.values(err.errors)
            .map(validationError => validationError.message)
            .join(' ');
    }

    if (err.name === 'CastError') {
        statusCode = 400;
        message = 'Invalid card ID.';
    }

    // Unexpected server errors are logged above but not shown to visitors.
    if (statusCode >= 500 || !message) {
        message = 'Something went wrong.';
    }

    res.status(statusCode).send(message);
});


const port = process.env.PORT || 3000;

// One HTTP server for the site and the live life tracker connections.
const server = http.createServer(app);
attachLiveGames(server, { sessionMiddleware, passport });

server.listen(port, () => {
    console.log(`Serving on port ${port}`);

    // Downloads the Card Kingdom price list in the background so the
    // first price lookup does not have to wait for it.
    loadCardKingdomPrices();
});
