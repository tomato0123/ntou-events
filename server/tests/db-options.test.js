const test = require('node:test');
const assert = require('node:assert/strict');
const dbOptions = require('../db-options');

test('Local development keeps PG* defaults, Render requires a URL', () => {
  assert.deepEqual(dbOptions({}), { connectionTimeoutMillis: 5000 });
  assert.throws(() => dbOptions({ RENDER: 'true' }), /Set DATABASE_URL/);
});

test('Neon verifies TLS and retains other URL parameters', () => {
  const options = dbOptions({
    DATABASE_URL: 'postgresql://test:p%40ss@sample.neon.tech/neondb?sslmode=require&channel_binding=require'
  });
  const url = new URL(options.connectionString);
  assert.equal(url.searchParams.get('sslmode'), 'verify-full');
  assert.equal(url.searchParams.get('channel_binding'), 'require');
  assert.equal(url.password, 'p%40ss');
});

test('Invalid database config does not print the input', () => {
  assert.throws(() => dbOptions({ DATABASE_URL: 'bad secret' }), {
    message: 'Invalid PostgreSQL DATABASE_URL'
  });
});
