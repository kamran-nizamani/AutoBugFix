import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { test } from 'node:test';

// Import the production Express bundle without starting a listener or
// contacting MongoDB/AI providers. All credentials below are synthetic.
process.env.NODE_ENV = 'production';
process.env.VERCEL = '1';
process.env.MONGODB_URI = '';
process.env.GEMINI_API_KEY = '';
process.env.GOOGLE_API_KEY = '';
process.env.AI_API_KEY = '';
const require = createRequire(import.meta.url);
const app = require('../dist/server.cjs').default;

test('simulated auth returns public profiles without internal credentials', { timeout: 20_000 }, async (t) => {
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const profileKeys = ['avatarUrl', 'email', 'id', 'name', 'role', 'twoFactorEnabled'];
  async function request(path, body, expectedStatus = 200) {
    const options = body === undefined ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    };
    const response = await fetch(base + '/api/auth/' + path, options);
    assert.equal(response.status, expectedStatus);
    return response.json();
  }
  function publicProfile(profile) {
    assert.ok(profile);
    // Assert the shape, not values of any private attributes.
    assert.deepEqual(Object.keys(profile).sort(), profileKeys);
    assert.equal(typeof profile.twoFactorEnabled, 'boolean');
  }
  const credentials = {
    email: 'auth-regression@example.invalid', password: 'synthetic-not-a-secret',
    name: 'Regression Test', role: 'developer',
  };
  const registered = await request('register', credentials);
  publicProfile(registered.user);
  const id = registered.user.id;
  assert.equal(registered.user.email, credentials.email);
  const me = await request('me', {});
  publicProfile(me.user);
  assert.equal(me.user.id, id);
  const list = await request('users');
  assert.ok(list.users.some(user => user.id === id));
  list.users.forEach(publicProfile);
  const switched = await request('switch-user', { id });
  publicProfile(switched.user);
  assert.equal(switched.user.id, id);
  const loggedIn = await request('login', credentials);
  publicProfile(loggedIn.user);
  assert.equal(loggedIn.user.id, id);
  const enabled = await request('toggle-2fa', {});
  assert.deepEqual(enabled, { status: 'ok', twoFactorEnabled: true });
  const challenge = await request('login', credentials);
  assert.deepEqual(challenge, { requireTwoFactor: true });
  const verified = await request('login', { ...credentials, code: '123456' });
  publicProfile(verified.user);
  assert.equal(verified.user.twoFactorEnabled, true);
  assert.equal(verified.user.id, id);
  const disabled = await request('toggle-2fa', {});
  assert.deepEqual(disabled, { status: 'ok', twoFactorEnabled: false });
  const refreshed = await request('me', {});
  publicProfile(refreshed.user);
  assert.equal(refreshed.user.twoFactorEnabled, false);
});
