// The few vitest matchers the tests use, on node:assert: hooked extensions bring no dependency.
import assert from 'node:assert/strict';

export function expect(actual, message) {
  return {
    toBe: (v) => assert.equal(actual, v, message),
    toEqual: (v) => assert.deepEqual(actual, v, message),
    toMatchObject: (v) => assert.partialDeepStrictEqual(actual, v, message),
    toMatch: (re) => assert.match(actual, re, message),
    toHaveLength: (n) => assert.equal(actual.length, n, message),
    toBeNull: () => assert.equal(actual, null, message),
    toBeUndefined: () => assert.equal(actual, undefined, message),
    toBeTruthy: () => assert.ok(actual, message),
    toBeLessThanOrEqual: (n) => assert.ok(actual <= n, `${actual} > ${n}`),
    toBeGreaterThanOrEqual: (n) => assert.ok(actual >= n, `${actual} < ${n}`),
    toThrow: (re) => assert.throws(actual, re, message),
    rejects: { toThrow: (re) => assert.rejects(actual, re, message) },
  };
}
