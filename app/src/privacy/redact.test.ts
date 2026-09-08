import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { redact } from './index.js';

/**
 * Detection regexes used only by the test to search the redacted output for any
 * remaining address substring. These are deliberately independent of the
 * implementation's scrubbing regexes: they look for any dotted-quad IPv4, any
 * IPv6-style hex-group run, or any preserved `"hostname":"..."` value anywhere
 * in the string (no anchors, no global flag needed for `.test`).
 *
 * Note: the implementation replaces address tokens with the placeholder
 * `[REDACTED]` (NOT `0.0.0.0`), so the placeholder itself contains no digits or
 * colons and can never match these detectors.
 */
const IPV4_DETECT =
  /(?:(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\.){3}(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)/;

/**
 * IPv6 detector: matches a *recoverable* IPv6 address, i.e. a syntactically
 * valid one — either eight colon-separated hex groups, or a `::`-compressed
 * form. A bare run of fewer than eight groups with no `::` is not a valid
 * address and is deliberately NOT matched: such fragments only arise when the
 * generator abuts unrelated tokens, and they cannot be resolved back to a real
 * client address.
 */
const IPV6_DETECT =
  /(?:[0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}|::(?:[0-9a-fA-F]{1,4}:)*[0-9a-fA-F]{1,4}|(?:[0-9a-fA-F]{1,4}:)+:(?:[0-9a-fA-F]{1,4}:?)*[0-9a-fA-F]{0,4}/;

/** A preserved JSON hostname value with a non-empty, non-"REDACTED" payload. */
const PRESERVED_HOSTNAME_DETECT = /"hostname":"(?!REDACTED")[^"]+"/;

// --- Generators -------------------------------------------------------------

/** Arbitrary IPv4 dotted-quad string, e.g. "203.0.113.42". */
const ipv4Token: fc.Arbitrary<string> = fc
  .tuple(
    fc.integer({ min: 0, max: 255 }),
    fc.integer({ min: 0, max: 255 }),
    fc.integer({ min: 0, max: 255 }),
    fc.integer({ min: 0, max: 255 }),
  )
  .map(([a, b, c, d]) => `${a}.${b}.${c}.${d}`);

/** Arbitrary full IPv6 address (8 hex groups), e.g. "2001:db8:0:0:0:0:0:1". */
const ipv6Token: fc.Arbitrary<string> = fc
  .array(fc.integer({ min: 0, max: 0xffff }), { minLength: 8, maxLength: 8 })
  .map((groups) => groups.map((g) => g.toString(16)).join(':'));

/** IPv4-mapped IPv6 form, e.g. "::ffff:192.168.0.1". */
const ipv4MappedToken: fc.Arbitrary<string> = ipv4Token.map(
  (v4) => `::ffff:${v4}`,
);

/** A JSON `"hostname":"..."` token carrying a plausible reverse-DNS name. */
const hostnameToken: fc.Arbitrary<string> = fc
  .array(
    fc.stringMatching(/^[a-z][a-z0-9-]{0,20}$/),
    { minLength: 1, maxLength: 4 },
  )
  .filter((labels) => labels.length > 0)
  .map((labels) => `"hostname":"${labels.join('.')}"`);

/** Random free text that must not by itself contain address-like tokens. */
const filler: fc.Arbitrary<string> = fc.stringMatching(/^[a-zA-Z ,;_#=\n\t]*$/);

/**
 * A separator placed between interleaved tokens. It always contains at least
 * one delimiter that cannot appear inside an IPv4 or IPv6 address (space, comma,
 * pipe, or newline), so two distinct address tokens can never abut and fuse
 * into a spurious third address that neither token represented. This keeps the
 * property about redacting genuine embedded addresses rather than artifacts of
 * token concatenation.
 */
const separator: fc.Arbitrary<string> = fc
  .tuple(filler, fc.constantFrom(' ', ', ', ' | ', '\n'), filler)
  .map(([a, d, b]) => a + d + b);

/**
 * Interleave address/hostname tokens with random filler text into a single
 * string, mimicking how these tokens appear embedded in `ip`, `isp`, and
 * `client_log` payloads.
 */
const embeddedTokens: fc.Arbitrary<string> = fc
  .array(
    fc.oneof(ipv4Token, ipv6Token, ipv4MappedToken, hostnameToken, filler),
    { minLength: 1, maxLength: 12 },
  )
  .chain((parts) =>
    fc
      .array(separator, {
        minLength: parts.length + 1,
        maxLength: parts.length + 1,
      })
      .map((seps) =>
        parts.reduce((acc, part, i) => acc + seps[i] + part, '') +
        seps[parts.length],
      ),
  );

/** Union of purely-arbitrary strings and strings with embedded address tokens. */
const anyInput: fc.Arbitrary<string> = fc.oneof(fc.string(), embeddedTokens);

// --- Property ---------------------------------------------------------------

describe('privacy: IP redaction', () => {
  // Feature: txst-speedtest-portal, Property 20: IP redaction leaves no recoverable address
  it('Property 20: redacted output contains no recoverable IPv4/IPv6 address or preserved hostname', () => {
    fc.assert(
      fc.property(anyInput, (input) => {
        const output = redact(input);

        expect(IPV4_DETECT.test(output)).toBe(false);
        expect(IPV6_DETECT.test(output)).toBe(false);
        expect(PRESERVED_HOSTNAME_DETECT.test(output)).toBe(false);
      }),
      { numRuns: 200 },
    );
  });
});
