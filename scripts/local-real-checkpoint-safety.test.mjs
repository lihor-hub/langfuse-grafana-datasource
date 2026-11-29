import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, chmodSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { privateStorage, secretFreePredicate } from './local-real-checkpoint-safety.mjs';

test('checkpoint storage rejects checkout paths, symlink aliases and readable directories', () => {
  const fixture = mkdtempSync(join(tmpdir(), 'checkpoint-safety-'));
  try {
    const checkout = join(fixture, 'checkout');
    mkdirSync(checkout);
    const storage = join(fixture, 'private');
    assert.equal(privateStorage(storage, checkout), storage);
    assert.throws(() => privateStorage(checkout, checkout));
    assert.throws(() => privateStorage(join(checkout, 'nested'), checkout));
    const alias = join(fixture, 'alias');
    symlinkSync(checkout, alias);
    assert.throws(() => privateStorage(alias, checkout));
    chmodSync(storage, 0o750);
    assert.throws(() => privateStorage(storage, checkout));
    assert.throws(() => privateStorage('relative-path', checkout));
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

test('audit detects raw, URL-encoded, base64 and complete Basic Auth credentials', () => {
  const publicKey = 'synthetic-public';
  const secretKey = 'synthetic-secret:/+';
  const safe = secretFreePredicate(publicKey, secretKey);
  for (const value of [
    secretKey,
    encodeURIComponent(secretKey),
    Buffer.from(secretKey).toString('base64'),
    Buffer.from(secretKey).toString('base64url'),
    Buffer.from(`${publicKey}:${secretKey}`).toString('base64'),
  ]) {
    assert.equal(safe({ nested: ['prefix' + value + 'suffix'] }), false);
  }
  assert.equal(safe({ secureJsonFields: { basicAuthPassword: true }, basicAuthUser: publicKey }), true);
  assert.equal(safe(null), true);
});
