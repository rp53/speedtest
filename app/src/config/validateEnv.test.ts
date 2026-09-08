import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import {
  validateEnv,
  REQUIRED_ENV_VARS,
  OPTIONAL_ENV_VARS,
  type EnvMap,
  type RequiredEnvVar,
} from './index.js';

/**
 * Per-required-variable states we want the generator to explore. Only `valid`
 * counts as "present and non-empty"; the other three must all be treated as
 * missing/empty by `validateEnv`.
 */
type RequiredVarState = 'absent' | 'empty' | 'whitespace' | 'valid';

/** Arbitrary whitespace-only string (spaces, tabs, newlines, etc.). */
const whitespaceArb = fc
  .array(fc.constantFrom(' ', '\t', '\n', '\r', '\f', '\v'), {
    minLength: 1,
    maxLength: 6,
  })
  .map((chars) => chars.join(''));

/** Arbitrary valid value: non-empty once trimmed. */
const validValueArb = fc
  .string({ minLength: 1, maxLength: 24 })
  .filter((s) => s.trim() !== '');

describe('validateEnv', () => {
  // Feature: txst-speedtest-portal, Property 18: Startup env validation names every missing required variable
  it('Property 18: succeeds iff every required var is present and non-empty; missing set equals exactly the absent/empty required vars', () => {
    // Generator: assign each required var an independent state, and mix in
    // arbitrary optional/extra vars (which must never affect the outcome).
    const requiredStatesArb = fc.record(
      Object.fromEntries(
        REQUIRED_ENV_VARS.map((key) => [
          key,
          fc.constantFrom<RequiredVarState>(
            'absent',
            'empty',
            'whitespace',
            'valid',
          ),
        ]),
      ) as Record<RequiredEnvVar, fc.Arbitrary<RequiredVarState>>,
    ) as fc.Arbitrary<Record<RequiredEnvVar, RequiredVarState>>;

    // Arbitrary extra/optional vars: any of the known optional names plus
    // random junk keys, each with an arbitrary string value.
    const extraVarsArb = fc.dictionary(
      fc.oneof(
        fc.constantFrom(...OPTIONAL_ENV_VARS),
        fc.string({ minLength: 1, maxLength: 12 }),
      ),
      fc.string({ maxLength: 24 }),
      { maxKeys: 8 },
    );

    fc.assert(
      fc.property(
        requiredStatesArb,
        extraVarsArb,
        fc.array(validValueArb, { minLength: REQUIRED_ENV_VARS.length, maxLength: REQUIRED_ENV_VARS.length }),
        whitespaceArb,
        (states, extras, validValues, ws) => {
          // Build the env map from the per-var states.
          const env: EnvMap = {};
          const expectedMissing = new Set<RequiredEnvVar>();

          REQUIRED_ENV_VARS.forEach((key, i) => {
            switch (states[key]) {
              case 'absent':
                // leave undefined (do not set the key)
                expectedMissing.add(key);
                break;
              case 'empty':
                env[key] = '';
                expectedMissing.add(key);
                break;
              case 'whitespace':
                env[key] = ws;
                expectedMissing.add(key);
                break;
              case 'valid':
                env[key] = validValues[i];
                break;
            }
          });

          // Layer in arbitrary extra/optional vars, but never overwrite a
          // required key so the intended state is preserved.
          for (const [k, v] of Object.entries(extras)) {
            if (!(REQUIRED_ENV_VARS as readonly string[]).includes(k)) {
              env[k] = v;
            }
          }

          const result = validateEnv(env);

          // ok === (expected missing set is empty)
          expect(result.ok).toBe(expectedMissing.size === 0);

          if (result.ok) {
            // Success path: every required var is exposed with its exact value.
            for (const key of REQUIRED_ENV_VARS) {
              expect(result.env[key]).toBe(env[key]);
            }
          } else {
            // Failure path: reported missing set equals EXACTLY the expected set.
            expect(new Set(result.missing)).toEqual(expectedMissing);
            // And no duplicates / stray entries beyond the required schema.
            expect(result.missing.length).toBe(expectedMissing.size);
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});
