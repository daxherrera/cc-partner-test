import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveEnvironment, walletPreset } from '../app/ccEnvironment.ts';
import {
  createCcReader,
  currentIdentity,
  linkedCcWallet,
} from '../app/connect-cc/partnerApi.ts';
import { withSignInContext } from '../app/connect-cc/signInContext.ts';

const dev = resolveEnvironment({}, 'dev');
const prod = resolveEnvironment({}, 'prod');

test('all pages default to CC dev, its wallet and its USDC mint', () => {
  assert.deepEqual(resolveEnvironment({}), dev);
  assert.deepEqual(resolveEnvironment({ network: 'mainnet' }), dev);
  assert.equal(dev.network, 'devnet');
  assert.equal(dev.siteUrl, 'https://dev.collectorcrypt.com');
  assert.equal(dev.usdcMint, 'Gh9ZwEmdLJ8DscKNTkTqPbNwLNNBjuSzaG9Vp2KGtKJr');
  assert.equal(prod.network, 'mainnet');
  assert.equal(prod.siteUrl, 'https://collectorcrypt.com');
  assert.equal(prod.usdcMint, 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');
});

test('a known CC API wins over stale settings from the opposite cluster', () => {
  assert.deepEqual(resolveEnvironment({ apiUrl: 'https://API.collectorcrypt.com:443' }), prod);
  for (const [expected, other] of [[dev, prod], [prod, dev]]) {
    assert.deepEqual(
      resolveEnvironment({ ...other, apiUrl: expected.apiUrl + '/' }),
      expected,
    );
  }
});

test('a local API uses the configured network and local overrides', () => {
  const options = {
    apiUrl: 'http://localhost:5002',
    appId: 'local-app',
    network: 'mainnet',
    siteUrl: 'http://localhost:8000',
  };
  assert.deepEqual(resolveEnvironment(options), { ...prod, ...options });
  assert.deepEqual(resolveEnvironment(options, 'dev'), dev);
  assert.deepEqual(resolveEnvironment(options, 'prod'), prod);
});

test('only /connect-cc can override the wallet environment', () => {
  for (const pathname of ['/', '/siws', '/api/helius']) {
    assert.equal(walletPreset({ pathname, search: '?cc=prod' }), null);
  }
  assert.equal(walletPreset(), null);
  assert.equal(walletPreset({ pathname: '/connect-cc', search: '?cc=prod' }), 'prod');
  assert.equal(walletPreset({ pathname: '/connect-cc/', search: '?cc=dev' }), 'dev');
  assert.equal(walletPreset({ pathname: '/connect-cc', search: '?cc=local' }), null);
});

const user = {
  id: 'partner-user',
  linkedAccounts: [
    { type: 'wallet', chainType: 'solana', address: 'first' },
    { type: 'wallet', chainType: 'solana', address: 'selected' },
    { type: 'wallet', chainType: 'ethereum', address: 'evm' },
    { type: 'cross_app', address: 'other' },
  ],
};

test('the selector requires this partner user and a connected linked Solana wallet', () => {
  assert.equal(linkedCcWallet(user, 'selected'), 'selected');
  assert.equal(linkedCcWallet(null, 'selected'), null);
  for (const address of [null, '', 'unlinked', 'evm', 'other']) {
    assert.equal(linkedCcWallet(user, address), null);
  }
  assert.throws(() => createCcReader(dev.apiUrl, '', () => {}), /wallet/);
});

test('the panel waits for the identity token to match the active user', () => {
  const claims = { sub: user.id };
  const token = 'demo.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.demo';
  assert.deepEqual(currentIdentity(user, token), { claims, token });
  assert.equal(currentIdentity({ ...user, id: 'new-user' }, token), null);
  assert.equal(currentIdentity(null, token), null);
  assert.equal(currentIdentity(user, null), null);
  assert.equal(currentIdentity(user, 'invalid'), null);
});

function makeReader(t) {
  const calls = [];
  const results = [];
  t.mock.method(globalThis, 'fetch', (url, options) => {
    const { promise, resolve, reject } = Promise.withResolvers();
    calls.push({ url, options, resolve, reject });
    return promise;
  });
  const reader = createCcReader(dev.apiUrl, 'selected', result => results.push(result));
  return { calls, results, reader };
}

test('the three API buttons always use the chosen wallet and current token', async t => {
  const { calls, results, reader } = makeReader(t);
  for (const path of ['/users/info', '/users/cards', '/shipping-address']) {
    const pending = reader.load(path, 'test-token');
    const { url, options, resolve } = calls.at(-1);
    assert.equal(url, dev.apiUrl + path);
    assert.equal(options.headers['X-CC-Wallet'], 'selected');
    assert.equal(options.headers.Authorization, 'Bearer test-token');
    assert.equal(options.cache, 'no-store');
    resolve(Response.json({ example: path }));
    await pending;
    assert.deepEqual(results.at(-1).body, { example: path });
  }
});

test('duplicate clicks reuse the pending request and late reads cannot replace the latest result', async t => {
  const { calls, results, reader } = makeReader(t);
  const first = reader.load('/users/info', 'test-token');
  await reader.load('/users/info', 'test-token');
  assert.equal(calls.length, 1);
  const second = reader.load('/users/cards', 'test-token');
  assert.equal(calls[0].options.signal.aborted, true);
  calls[1].resolve(Response.json(['cards']));
  await second;
  calls[0].resolve(Response.json(['old profile']));
  await first;
  assert.deepEqual(results.at(-1).body, ['cards']);
  assert.equal(results.length, 3);
});

test('logout, unlink, disconnect and account switch cancel reads including late errors', async t => {
  const { calls, results, reader } = makeReader(t);
  const first = reader.load('/shipping-address', 'test-token');
  reader.cancel();
  calls[0].resolve(Response.json(['old shipping']));
  await first;
  const second = reader.load('/users/info', 'test-token');
  reader.cancel();
  calls[1].reject(new Error('late error'));
  await second;
  assert.ok(calls.every(call => call.options.signal.aborted));
  assert.deepEqual(results.map(result => result.status), ['pending', 'pending']);
});

test('SIWS display context is limited to the current site, message and signing lifetime', async t => {
  const listeners = new Set();
  globalThis.window = {
    addEventListener: (_, fn) => listeners.add(fn),
    removeEventListener: (_, fn) => listeners.delete(fn),
  };
  t.after(() => { delete globalThis.window; });
  const replies = [];
  const source = { postMessage: (...args) => replies.push(args) };
  const data = { type: 'cc:sign-in-context', message: 'SIWS example', requestId: 'r1' };
  const event = { data, source, origin: dev.siteUrl };
  const verify = async () => {
    assert.equal(listeners.size, 1);
    const [reply] = listeners;
    reply({ ...event, origin: prod.siteUrl });
    reply({ ...event, source: null });
    reply({ ...event, data: { ...data, message: 'different' } });
    reply({ ...event, data: { ...data, requestId: 1 } });
    reply(event);
    return 'signed';
  };

  assert.equal(await withSignInContext(dev.siteUrl, data.message, user.id, verify), 'signed');
  assert.equal(listeners.size, 0);
  await assert.rejects(withSignInContext(dev.siteUrl, data.message, undefined, async () => {
    await verify();
    throw new Error('cancelled');
  }), /cancelled/);
  assert.equal(listeners.size, 0);
  const result = { type: 'cc:sign-in-context-result', requestId: 'r1' };
  assert.deepEqual(replies, [
    [{ ...result, action: 'link', account: user.id }, dev.siteUrl],
    [{ ...result, action: 'login' }, dev.siteUrl],
  ]);
});
