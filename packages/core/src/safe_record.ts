import { z } from 'zod';

/**
 * Keys that can reach Object.prototype when a parsed record is later merged,
 * spread or assigned into another object. `JSON.parse` turns `"__proto__"` into
 * an ordinary own property, so untrusted payloads can carry it.
 */
export const PROTOTYPE_POLLUTION_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Returns a copy of `input` with every prototype-pollution key removed, at every
 * depth of plain objects and arrays. Non-plain values (Date, Map, class
 * instances, primitives) are returned unchanged.
 */
export function stripPrototypePollutionKeys(input: unknown): unknown {
  if (Array.isArray(input)) return input.map(stripPrototypePollutionKeys);
  if (!isPlainObject(input)) return input;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(input)) {
    if (PROTOTYPE_POLLUTION_KEYS.has(key)) continue;
    out[key] = stripPrototypePollutionKeys(input[key]);
  }
  return out;
}

/**
 * A string-keyed record that silently drops `__proto__` / `constructor` /
 * `prototype` keys (recursively) before validating values, so a poisoned
 * payload can neither fail validation on the poisoned key nor carry it
 * downstream.
 */
export function safeRecord<V extends z.ZodTypeAny>(valueSchema: V) {
  return z.preprocess(stripPrototypePollutionKeys, z.record(z.string(), valueSchema));
}
