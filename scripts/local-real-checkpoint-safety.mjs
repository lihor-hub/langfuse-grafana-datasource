import assert from 'node:assert/strict';
import { mkdirSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, relative } from 'node:path';

export function privateStorage(path, checkout = process.cwd()) {
  assert(path && isAbsolute(path), 'Private absolute checkpoint storage is required.');
  mkdirSync(path, { recursive: true, mode: 0o700 });
  const canonical = realpathSync(path);
  const fromCheckout = relative(realpathSync(checkout), canonical);
  assert(
    fromCheckout.startsWith('..' + '/') || isAbsolute(fromCheckout),
    'Checkpoint storage must be outside the checkout.'
  );
  const info = statSync(canonical);
  assert(
    (info.mode & 0o777) === 0o700 && info.uid === process.getuid(),
    'Checkpoint storage must be owned by this user with mode 0700.'
  );
  return canonical;
}

export function secretFreePredicate(publicKey, secretKey) {
  const values = [
    secretKey,
    encodeURIComponent(secretKey),
    Buffer.from(secretKey).toString('base64'),
    Buffer.from(secretKey).toString('base64url'),
    Buffer.from(`${publicKey}:${secretKey}`).toString('base64'),
  ];
  return (value) => values.every((needle) => !(JSON.stringify(value) ?? '').includes(needle));
}
