const assert = require('node:assert/strict');
const { drizzle } = require('drizzle-orm/postgres');
const { createScopes } = require('drizzle-module-grants');
const { grant } = require('drizzle-module-grants/migrations');

const db = drizzle('postgres://localhost:1/unused');
const { matches } = createScopes(db, { matches: 'matches_runtime' });
assert.equal(typeof matches.batch, 'function');
assert.equal(typeof grant, 'function');
