const assert = require('node:assert/strict');
const test = require('node:test');
const IracingAuth = require('../src/iracing/auth');
const IracingAPI = require('../src/iracing/api');

console.log = () => {};
console.error = () => {};

const HOUR = 60 * 60 * 1000;
const token = (n) => ({ status: 200, body: { access_token: `a${n}`, refresh_token: `r${n}`, expires_in: 600, refresh_token_expires_in: 604800 } });
const refused = (description, headers = {}) => ({ status: 401, headers, body: { error_description: description } });

/** An auth client whose token endpoint gives these replies in turn. */
function setup(t, replies) {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-22T15:00:00Z') });
  const auth = new IracingAuth({ username: 'Me@Example.com', password: 'p', clientId: 'id', clientSecret: 's' });
  const sent = [];
  auth._post = async (body) => {
    sent.push(Object.fromEntries(new URLSearchParams(body)));
    const reply = replies.shift();
    if (reply instanceof Error) throw reply;
    return { status: reply.status, headers: reply.headers || {}, body: JSON.stringify(reply.body) };
  };
  return { auth, sent, grants: () => sent.map((s) => s.refresh_token || s.grant_type) };
}

test('the session is renewed with each new refresh token, by one request at a time', async (t) => {
  const { auth, grants } = setup(t, [token(1), token(2), token(3)]);
  assert.deepEqual(await Promise.all([auth.getToken(), auth.getToken()]), ['a1', 'a1']);
  t.mock.timers.tick(10 * 60 * 1000);
  assert.deepEqual(await Promise.all([auth.getToken(), auth.getToken()]), ['a2', 'a2']);
  t.mock.timers.tick(10 * 60 * 1000);
  assert.equal(await auth.getToken(), 'a3');
  assert.deepEqual(grants(), ['password_limited', 'r1', 'r2']);
});

test('an ended session logs in again and never reuses the dead refresh token', async (t) => {
  const { auth, grants } = setup(t, [token(1), refused('expired'), refused('rate limit exceeded; retry after 60 seconds'), token(2)]);
  await auth.getToken();
  t.mock.timers.tick(10 * 60 * 1000);
  await assert.rejects(auth.getToken(), /rate limit/);
  t.mock.timers.tick(62 * 1000);
  assert.equal(await auth.getToken(), 'a2');
  assert.deepEqual(grants(), ['password_limited', 'r1', 'password_limited', 'password_limited']);
});

test('nothing is sent while iRacing says to wait', async (t) => {
  const { auth, sent } = setup(t, [refused('slow down', { 'retry-after': '92' }), token(1)]);
  await assert.rejects(auth.getToken());
  t.mock.timers.tick(90 * 1000);
  await assert.rejects(auth.getToken(), (e) => e.authFailed && /not trying again until/.test(e.message));
  assert.equal(sent.length, 1);
  t.mock.timers.tick(5 * 1000);
  assert.equal(await auth.getToken(), 'a1');
});

test('a rejected login is not repeated for an hour, and gives the request id', async (t) => {
  const { auth, sent } = setup(t, [refused('invalid client', { 'x-request-id': 'abc' }), token(1)]);
  await assert.rejects(auth.getToken(), /invalid client \[request abc\]/);
  t.mock.timers.tick(HOUR - 1000);
  await assert.rejects(auth.getToken(), /invalid client/);
  assert.equal(sent.length, 1);
  t.mock.timers.tick(2000);
  assert.equal(await auth.getToken(), 'a1');
});

test('a network problem keeps the session instead of using up a login', async (t) => {
  const { auth, grants } = setup(t, [token(1), new Error('ECONNRESET'), token(2)]);
  await auth.getToken();
  t.mock.timers.tick(10 * 60 * 1000);
  await assert.rejects(auth.getToken(), /ECONNRESET/);
  assert.equal(await auth.getToken(), 'a2');
  assert.deepEqual(grants(), ['password_limited', 'r1', 'r1']);
});

test('a request refused by the API renews the session and is retried once', async (t) => {
  const { auth, grants } = setup(t, [token(1), token(2), token(3)]);
  const api = new IracingAPI(auth);
  const used = [];
  api._get = async (url, accessToken) => {
    used.push(accessToken);
    if (accessToken === 'a2') return { ok: true };
    throw Object.assign(new Error('unauthorized'), { status: 401 });
  };
  assert.deepEqual(await api.requestLive('/data/x'), { ok: true });
  assert.deepEqual(used, ['a1', 'a2']);

  api._get = async () => { throw Object.assign(new Error('unauthorized'), { status: 401 }); };
  await assert.rejects(api.requestLive('/data/x'), /unauthorized/);
  assert.deepEqual(grants(), ['password_limited', 'r1', 'r2']);
});

test('secrets are masked as iRacing requires', async (t) => {
  const { auth, sent } = setup(t, [token(1)]);
  await auth.getToken();
  const sha = (s) => require('node:crypto').createHash('sha256').update(s).digest('base64');
  assert.equal(sent[0].password, sha('pme@example.com'));
  assert.equal(sent[0].client_secret, sha('sid'));
});
