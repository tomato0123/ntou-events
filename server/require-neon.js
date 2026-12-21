'use strict';

// Read only the URL so unrelated root settings cannot override server/.env.
const { readFileSync } = require('node:fs');
const { parseEnv } = require('node:util');
const { join } = require('node:path');
process.env.DATABASE_URL ||= parseEnv(readFileSync(join(__dirname, '..', '.env'), 'utf8')).DATABASE_URL || '';
if (!process.env.DATABASE_URL) {
  throw new Error('Neon requires DATABASE_URL in the repository root .env');
}
process.env.USE_MOCK_DB = 'false';
