const crypto = require('crypto');
const http = require('http');
const { Routes } = require('discord.js');

const DEFAULT_PORT = 3021;
const MAX_AGE_SECONDS = 300;
const MAX_BODY_BYTES = 1024 * 1024;
const ED25519_KEY_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

function createVerifier(publicKeyHex) {
  const key = crypto.createPublicKey({
    key: Buffer.concat([ED25519_KEY_PREFIX, Buffer.from(publicKeyHex, 'hex')]),
    format: 'der',
    type: 'spki',
  });

  return (signature, timestamp, body) => {
    if (!/^[0-9a-f]{128}$/i.test(signature || '') || !/^\d+$/.test(timestamp || '')) return false;
    if (Math.abs(Date.now() / 1000 - Number(timestamp)) > MAX_AGE_SECONDS) return false;
    return crypto.verify(null, Buffer.concat([Buffer.from(timestamp), body]), key, Buffer.from(signature, 'hex'));
  };
}

/**
 * Accepts interactions that Discord signed and the website passed on, and hands them to
 * discord.js as if they had come over the gateway. discord.js then replies through
 * Discord's callback endpoint, so the HTTP response here is an empty 202.
 */
function createServer(client, publicKeyHex) {
  const verify = createVerifier(publicKeyHex);

  return http.createServer((req, res) => {
    const finish = (status) => res.writeHead(status).end();
    if (req.method !== 'POST' || req.url !== '/interactions') return finish(404);

    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size <= MAX_BODY_BYTES) chunks.push(chunk);
    });
    req.on('end', () => {
      if (size > MAX_BODY_BYTES) return finish(413);

      const body = Buffer.concat(chunks);
      if (!verify(req.headers['x-signature-ed25519'], req.headers['x-signature-timestamp'], body)) return finish(401);

      let payload;
      try {
        payload = JSON.parse(body);
      } catch {
        return finish(400);
      }

      finish(202);
      try {
        client.actions.InteractionCreate.handle(payload);
      } catch (error) {
        console.error('[Interactions] Could not handle a forwarded interaction:', error);
      }
    });
  });
}

/**
 * Discord sends interactions either over the gateway or to the app's Interactions
 * Endpoint URL, never both. Only listen when this app has an endpoint URL.
 */
async function startForwardedInteractions(client) {
  const app = await client.rest.get(Routes.currentApplication());
  if (!app.interactions_endpoint_url) return null;

  const port = Number(process.env.INTERACTIONS_PORT) || DEFAULT_PORT;
  const server = createServer(client, app.verify_key);
  server.on('error', (error) => console.error('[Interactions] Listener error:', error.message));
  server.listen(port, '127.0.0.1', () => {
    console.log(`[Interactions] Commands go to ${app.interactions_endpoint_url}, which must forward them to http://127.0.0.1:${port}/interactions`);
  });
  return server;
}

module.exports = { createServer, startForwardedInteractions };
