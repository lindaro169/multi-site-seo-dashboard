import test from 'node:test';
import assert from 'node:assert/strict';
import { assignKey, checkKeyFile, generateKey, isValidKey, keyFileUrl } from '../src/lib/indexnow-key.mjs';

test('generateKey：每次不同，且满足 IndexNow 格式', () => {
  const a = generateKey(); const b = generateKey();
  assert.notEqual(a, b);
  assert.ok(isValidKey(a));
  assert.equal(a.length, 32);
});

test('assignKey：给没有密钥的站生成，已有的不覆盖，不同站密钥不同', () => {
  const sites = [{ id: 'a', domain: 'a.com' }, { id: 'b', domain: 'b.com' }, { id: 'c', domain: 'c.com', indexNowKey: 'abcdef123456' }];
  const ra = assignKey(sites, 'a'); const rb = assignKey(sites, 'b.com');
  assert.ok(ra.created && rb.created);
  assert.notEqual(ra.key, rb.key);
  const rc = assignKey(sites, 'c');
  assert.equal(rc.created, false);
  assert.equal(sites[2].indexNowKey, 'abcdef123456');
  assert.throws(() => assignKey(sites, 'nope'), /not found/);
  assert.throws(() => assignKey([{ id: 'x', domain: 'x.com', indexNowKey: 'bad key!' }], 'x'), /not 8-128/);
});

test('checkKeyFile：内容一致才算可访问', async () => {
  const mk = (status, body) => async () => new Response(body, { status });
  assert.equal(keyFileUrl('a.com', 'k12345678'), 'https://a.com/k12345678.txt');
  assert.equal((await checkKeyFile('a.com', 'k12345678', mk(200, 'k12345678\n'))).ok, true);
  assert.match((await checkKeyFile('a.com', 'k12345678', mk(404, 'x'))).reason, /404/);
  assert.match((await checkKeyFile('a.com', 'k12345678', mk(200, '<html>'))).reason, /content/);
  assert.equal((await checkKeyFile('a.com', 'k12345678', async () => { throw new Error('boom'); })).ok, false);
});
