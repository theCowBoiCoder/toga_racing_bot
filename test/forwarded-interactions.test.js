const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const test = require('node:test');
const { Client, Events } = require('discord.js');
const { createServer } = require('../src/forwardedInteractions');
const { mergeCommands } = require('../src/utils/mergeCommands');

const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const publicKeyHex = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex');

const command = {
  id: '1', application_id: '2', type: 2, token: 'token', version: 1, guild_id: '3', channel_id: '4', locale: 'en-GB',
  channel: { id: '4', type: 0 }, entitlements: [], authorizing_integration_owners: {},
  member: { user: { id: '5', username: 'driver', discriminator: '0' }, roles: [], permissions: '0' },
  data: { id: '6', name: 'link', type: 1, options: [{ name: 'customer_number', type: 4, value: 123456 }] },
};

async function send(t, payload, { timestamp = Math.floor(Date.now() / 1000), tamper = false, path = '/interactions' } = {}) {
  const client = new Client({ intents: [] });
  client.user = { id: '2' }; // set once logged in
  const received = [];
  client.on(Events.InteractionCreate, (interaction) => received.push(interaction));
  const server = createServer(client, publicKeyHex);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); return client.destroy(); });

  const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const signature = crypto.sign(null, Buffer.from(timestamp + body), privateKey).toString('hex');
  const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
    method: 'POST',
    headers: { 'X-Signature-Ed25519': signature, 'X-Signature-Timestamp': String(timestamp) },
    body: tamper ? body.replace('123456', '999999') : body,
  });
  return { status: response.status, text: await response.text(), received };
}

test('a forwarded command reaches the normal command handler', async (t) => {
  const { status, text, received } = await send(t, command);
  assert.equal(status, 202);
  assert.equal(text, '');
  assert.equal(received.length, 1);
  assert.ok(received[0].isChatInputCommand());
  assert.equal(received[0].commandName, 'link');
  assert.equal(received[0].user.id, '5');
  assert.equal(received[0].options.getInteger('customer_number'), 123456);
});

test('requests Discord did not sign, or signed long ago, are refused', async (t) => {
  for (const options of [{ tamper: true }, { timestamp: Math.floor(Date.now() / 1000) - 3600 }]) {
    const { status, received } = await send(t, command, options);
    assert.equal(status, 401);
    assert.equal(received.length, 0);
  }
});

test('other paths and broken bodies are refused', async (t) => {
  assert.equal((await send(t, command, { path: '/' })).status, 404);
  assert.equal((await send(t, '{oops')).status, 400);
});

test('deploying keeps commands from other programs and replaces our own', () => {
  const existing = [{ id: '1', name: 'race-event', type: 1 }, { id: '2', name: 'link', type: 1, description: 'old' }];
  assert.deepEqual(mergeCommands(existing, [{ name: 'link', description: 'new' }]), [
    existing[0], { name: 'link', description: 'new' },
  ]);
});
