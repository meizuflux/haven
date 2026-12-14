import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEMO_RESIDENT_CACHE_KEY, clearDemoCache } from '../src/demo/cache';

test('a demo reset removes the cached resident state and leaves other browser keys alone', () => {
  const values = new Map<string, string>([
    [DEMO_RESIDENT_CACHE_KEY, JSON.stringify({ checked: ['medication'], messages: [] })],
    ['haven:other', 'keep'],
    ['unrelated', 'keep'],
  ]);
  const storage = {
    get length() { return values.size; },
    clear: () => values.clear(),
    getItem: (key: string) => values.get(key) ?? null,
    key: (index: number) => [...values.keys()][index] ?? null,
    removeItem: (key: string) => { values.delete(key); },
    setItem: (key: string, value: string) => { values.set(key, value); },
  } as Storage;
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  try {
    assert.equal(values.has(DEMO_RESIDENT_CACHE_KEY), true);
    clearDemoCache();
    assert.equal(values.has(DEMO_RESIDENT_CACHE_KEY), false);
    assert.equal(values.get('haven:other'), 'keep');
    assert.equal(values.get('unrelated'), 'keep');
  } finally {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else delete (globalThis as { localStorage?: unknown }).localStorage;
  }
});
