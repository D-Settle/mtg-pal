// One-time migration: gives every card that has no owner to one user.
// Cards added before accounts existed have no owner and are hidden
// from every collection until this is run.
//
// Usage: node scripts/assignCards.js <username>

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const mongoose = require('mongoose');
const Card = require('../models/card');
const User = require('../models/user');

async function main() {
    const username = (process.argv[2] || '').trim().toLowerCase();

    if (!username) {
        console.error('Usage: node scripts/assignCards.js <username>');
        process.exitCode = 1;
        return;
    }

    await mongoose.connect(process.env.DB_URL);

    try {
        const user = await User.findOne({ username });

        if (!user) {
            console.error(`No user named "${username}". Create the account first.`);
            process.exitCode = 1;
            return;
        }

        const result = await Card.updateMany(
            { owner: { $exists: false } },
            { $set: { owner: user._id } }
        );

        console.log(
            `Assigned ${result.modifiedCount} card(s) to ${user.username}.`
        );
    } finally {
        await mongoose.disconnect();
    }
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
