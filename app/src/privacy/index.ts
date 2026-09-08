/**
 * Privacy module.
 *
 * Owns IP redaction, metric formatting/unit conversion/validation helpers, and
 * the retention job (Tasks 4, 17).
 *
 * The redaction approach is ported directly from LibreSpeed's
 * `results/telemetry.php` (IPv4 / IPv6 / `"hostname":"..."` scrubbing) so the
 * portal reuses the upstream behavior. It is applied in the app service to the
 * `ip`, `isp`, and `client_log` fields before insert when
 * `REDACT_IP_ADDRESSES=true` (Req 9.3, Property 20).
 */

/**
 * Placeholder written in place of any redacted IPv4/IPv6 address token.
 *
 * LibreSpeed substitutes the literal `0.0.0.0`, but that is itself a valid IPv4
 * address, so a `0.0.0.0` placeholder would leave an address substring in the
 * output and violate Property 20. We use a non-address sentinel that contains
 * no digits or colons, so it can never match (or recombine into) an IPv4/IPv6
 * pattern.
 */
const REDACTED_ADDRESS = '[REDACTED]';

/** Placeholder written in place of a redacted JSON `hostname` value. */
const REDACTED_HOSTNAME = '"hostname":"REDACTED"';

/**
 * IPv4 address matcher.
 *
 * Ported from LibreSpeed's `$ipv4_regex`. Matches four dotted octets where each
 * octet is 0-255. Global so every occurrence in a string is scrubbed.
 */
const IPV4_REGEX =
  /(?:(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\.){3}(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)/g;

/**
 * IPv6 address matcher.
 *
 * Ported from LibreSpeed's `$ipv6_regex`. Covers full, compressed (`::`),
 * link-local (`fe80::...%zone`), and IPv4-mapped (`::ffff:1.2.3.4`) forms.
 * Global so every occurrence in a string is scrubbed.
 */
const IPV6_REGEX =
  /([0-9a-fA-F]{1,4}:){7,7}[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,7}:|([0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,5}(:[0-9a-fA-F]{1,4}){1,2}|([0-9a-fA-F]{1,4}:){1,4}(:[0-9a-fA-F]{1,4}){1,3}|([0-9a-fA-F]{1,4}:){1,3}(:[0-9a-fA-F]{1,4}){1,4}|([0-9a-fA-F]{1,4}:){1,2}(:[0-9a-fA-F]{1,4}){1,5}|[0-9a-fA-F]{1,4}:((:[0-9a-fA-F]{1,4}){1,6})|:((:[0-9a-fA-F]{1,4}){1,7}|:)|fe80:(:[0-9a-fA-F]{0,4}){0,4}%[0-9a-zA-Z]{1,}|::(ffff(:0{1,4}){0,1}:){0,1}((25[0-5]|(2[0-4]|1{0,1}[0-9]){0,1}[0-9])\.){3,3}(25[0-5]|(2[0-4]|1{0,1}[0-9]){0,1}[0-9])|([0-9a-fA-F]{1,4}:){1,4}:((25[0-5]|(2[0-4]|1{0,1}[0-9]){0,1}[0-9])\.){3,3}(25[0-5]|(2[0-4]|1{0,1}[0-9]){0,1}[0-9])/g;

/**
 * JSON `"hostname":"..."` matcher.
 *
 * Ported from LibreSpeed's `$hostname_regex`. `getIP.php` reverse-DNS output is
 * carried as a JSON `hostname` field; the whole key/value is replaced so a
 * hostname (which may itself embed or resolve to an address) is not preserved.
 */
const HOSTNAME_REGEX = /"hostname":"([^\\"]|\\")*"/g;

/**
 * Scrub IPv4, IPv6, and hostname tokens from a string so no full or partial
 * client address remains recoverable (Req 9.3, Property 20).
 *
 * Pure function: the same input always yields the same output and nothing else
 * is mutated. Applied to the `ip`, `isp`, and `client_log` fields before insert
 * when `REDACT_IP_ADDRESSES=true`.
 *
 * Order matters. Hostnames are scrubbed first. The IPv4 pass then runs before
 * IPv6 so that the dotted-quad tail of an IPv4-mapped IPv6 address (for example
 * the `1.2.3.4` in `::ffff:1.2.3.4`) is removed as a whole address rather than
 * being left as a stray fragment by the general IPv6 alternation. A final IPv4
 * pass runs after IPv6 as a safety net so any dotted-quad exposed by IPv6
 * substitution is also caught. The placeholder contains no digits or colons, so
 * substitutions can never recombine into a new matchable address.
 *
 * @param text Arbitrary input possibly containing address/hostname tokens.
 * @returns The input with every matched address or hostname token replaced.
 */
export function redact(text: string): string {
  return text
    .replace(HOSTNAME_REGEX, REDACTED_HOSTNAME)
    .replace(IPV4_REGEX, REDACTED_ADDRESS)
    .replace(IPV6_REGEX, REDACTED_ADDRESS)
    .replace(IPV4_REGEX, REDACTED_ADDRESS);
}

export {
  isExpired,
  startRetentionSweep,
  DEFAULT_RETENTION_SWEEP_INTERVAL_MS,
} from './retention.js';
export type {
  RetentionRepository,
  RetentionSweepOptions,
  RetentionSweepHandle,
} from './retention.js';
