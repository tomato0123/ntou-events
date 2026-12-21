'use strict';

module.exports = function dbOptions({ DATABASE_URL, RENDER } = process.env) {
  if (!DATABASE_URL) {
    if (RENDER === 'true') throw new Error('Set DATABASE_URL in Render Environment');
    return { connectionTimeoutMillis: 5000 };
  }
  let url;
  try {
    url = new URL(DATABASE_URL);
    if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname) throw new Error();
  } catch {
    throw new Error('Invalid PostgreSQL DATABASE_URL');
  }
  // Keep certificate and hostname validation explicit across pg versions.
  if (url.hostname.endsWith('.neon.tech')) url.searchParams.set('sslmode', 'verify-full');
  return { connectionString: url.href, connectionTimeoutMillis: 15000 };
};
