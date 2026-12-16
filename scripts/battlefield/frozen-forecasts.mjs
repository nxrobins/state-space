import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { hash } from '../liquid_contact_engine.mjs';
import { unpack } from './forecast-data.mjs';

// The browser and CPU comparisons share the same verified control build.
const control = JSON.parse(readFileSync(new URL('./paired-control.json', import.meta.url), 'utf8'));

export function verifyControl(hosted) {
  assert.equal(hosted.tree, control.tree, 'Wrong control tree');
  assert.equal(hosted.sdkSHA256, control.sdkSHA256, 'Wrong control SDK');
}

export const frozen = {
  inputs: 'bd97bcacd3b2a77a25fe43a712c83478443e9ca5fc0f9158e2b7dfe7ce76ed2e',
  expected: '2e521f016e6e98886b341544e7f714387898806dbc67c5ecb320144fb20a6108',
};

export function frozenRows(key) {
  const bytes = readFileSync(resolve(process.argv[2], key + '.json'));
  assert.equal(hash(bytes), frozen[key], 'Changed forecast ' + key);
  const rows = unpack(bytes.toString());
  assert.equal(rows.length, 53);
  return rows;
}
