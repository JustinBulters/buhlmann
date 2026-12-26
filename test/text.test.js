import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TEXT } from '../site/js/i18n.js';

const read = (name) => readFileSync(new URL(`../site/${name}`, import.meta.url), 'utf8');
const keys = Object.keys(TEXT.en);

test('English and Dutch have the same texts', () => {
  assert.deepEqual(Object.keys(TEXT.nl).sort(), [...keys].sort());
  for (const key of keys) {
    assert.equal(typeof TEXT.nl[key], typeof TEXT.en[key], key);
    if (typeof TEXT.en[key] === 'function') assert.equal(TEXT.nl[key].length, TEXT.en[key].length, `${key}: other parameters`);
    else assert.ok(String(TEXT.nl[key]).trim() && String(TEXT.en[key]).trim(), `${key} is empty`);
  }
});

test('every text the page asks for exists, and none is left over', () => {
  const code = read('js/app.js') + read('js/charts.js');
  const page = [...read('index.html').matchAll(/data-t(?:-aria)?="(\w+)"/g)].map((m) => m[1]);
  for (const [, key] of code.matchAll(/\bt\.(\w+)/g)) assert.ok(keys.includes(key), `t.${key} is missing`);
  for (const key of page) assert.ok(keys.includes(key), `data-t="${key}" is missing`);
  const all = code + page.join(' ');
  for (const key of keys) assert.match(all, new RegExp(`\\b${key}\\b`), `${key} is never used`);
});
