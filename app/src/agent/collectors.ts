/**
 * Telemetry_Agent collectors (Task 16.3).
 *
 * NOTE (telemetry simplification): the portal front-end no longer offers a
 * downloadable Telemetry_Agent. The browser now captures `os_info` (from the
 * navigator) and `network_info` (from `navigator.connection`) directly and
 * submits them with the result, and the connected Wi-Fi SSID is USER-PROVIDED
 * via an optional field in the pre-test form (a browser cannot read it). These
 * collectors are retained because the agent intake route/tests still exercise
 * the "collect host telemetry a browser cannot read" concept, and the intake
 * endpoint (`POST /api/agent/telemetry`) remains available; the "submit" half
 * lives in `./submit.ts`.
 *
 * The downloadable Telemetry_Agent captures host/network telemetry a browser
 * cannot read: the connected Wi-Fi SSID, network interface information, and
 * operating system information (Req 6.2). These collectors are the "collect"
 * half of the agent; the "submit" half lives in `./submit.ts`.
 *
 * Design goals (design.md "5. Agent Intake API", Req 6.2, 6.6):
 *  - Each collector returns a best-effort string, or `''` when the value cannot
 *    be determined on this host (Req 6.6). A collector NEVER throws: a missing
 *    tool, a non-zero exit, a timeout, or unparseable output all collapse to
 *    `''` so the agent keeps going and submits the remaining fields.
 *  - The one impure dependency — running a platform command — is injected as a
 *    {@link CommandRunner}. That makes every collector deterministically
 *    testable without spawning real processes, and lets the CLI wire a real
 *    runner in production.
 *  - OS info and network-interface info come from Node's built-in `node:os`,
 *    which is cross-platform and needs no external command.
 *
 * Requirements: 6.2, 6.6
 */

import os from 'node:os';

/**
 * A platform command runner. Given an executable and its arguments, resolves
 * with the command's stdout (as a string) on success.
 *
 * Contract for implementations:
 *  - Resolve with stdout when the command exits 0.
 *  - Reject (or resolve with a non-string) on any failure — a missing binary,
 *    a non-zero exit, or a timeout. Collectors treat any rejection as "value
 *    unavailable" and fall back to `''`, so a runner never needs to encode
 *    failure as a sentinel string.
 *
 * Injecting this seam is what keeps the collectors testable: tests pass a fake
 * runner that returns canned stdout or rejects, with no real subprocess.
 */
export type CommandRunner = (
  command: string,
  args: readonly string[],
) => Promise<string>;

/**
 * Operating-system information gathered from `node:os` (Req 6.2).
 *
 * Rendered to a single human-readable line for the `os_info` intake field.
 */
export interface OsInfo {
  platform: string;
  release: string;
  arch: string;
  hostname: string;
}

/**
 * Collect operating-system information via `node:os` (Req 6.2).
 *
 * Uses only in-process, cross-platform calls, so it does not need the injected
 * command runner. Each field is defended individually: if any `os.*` call
 * throws (it should not on a supported platform, but we never want the agent to
 * crash — Req 6.6), that field falls back to `''`.
 *
 * @returns The platform/release/arch/hostname, each `''` when unavailable.
 */
export function collectOsInfo(): OsInfo {
  const safe = (fn: () => string): string => {
    try {
      const v = fn();
      return typeof v === 'string' ? v : '';
    } catch {
      return '';
    }
  };
  return {
    platform: safe(() => os.platform()),
    release: safe(() => os.release()),
    arch: safe(() => os.arch()),
    hostname: safe(() => os.hostname()),
  };
}

/**
 * Render {@link OsInfo} to the single-line string submitted as `os_info`.
 *
 * Example: `"darwin 24.1.0 (arm64) host=mymac"`. When every field is empty the
 * result is `''` so a fully-unavailable OS collector still submits an empty
 * field rather than a string of separators (Req 6.6).
 */
export function formatOsInfo(info: OsInfo): string {
  const platformRelease = [info.platform, info.release].filter((s) => s !== '').join(' ');
  const arch = info.arch !== '' ? `(${info.arch})` : '';
  const host = info.hostname !== '' ? `host=${info.hostname}` : '';
  const line = [platformRelease, arch, host].filter((s) => s !== '').join(' ').trim();
  return line;
}

/**
 * Collect a summary of the host's network interfaces via `os.networkInterfaces()`
 * (Req 6.2).
 *
 * Produces one line per non-internal interface with its IPv4/IPv6 addresses,
 * e.g. `en0: 10.0.0.5, fe80::1`. Loopback / internal interfaces are skipped.
 * Any failure (or no usable interfaces) yields `''` (Req 6.6); the function
 * never throws.
 *
 * @returns A newline-joined interface summary, or `''` when none is available.
 */
export function collectNetworkInfo(): string {
  try {
    const ifaces = os.networkInterfaces();
    const lines: string[] = [];
    for (const [name, addrs] of Object.entries(ifaces)) {
      if (!addrs) continue;
      const external = addrs.filter((a) => !a.internal).map((a) => a.address);
      if (external.length > 0) {
        lines.push(`${name}: ${external.join(', ')}`);
      }
    }
    return lines.join('\n');
  } catch {
    return '';
  }
}

/**
 * Collect the connected Wi-Fi SSID using a best-effort, per-platform command
 * (Req 6.2). Returns `''` when the SSID cannot be determined — no Wi-Fi, the
 * tool is missing, the command fails, or the output cannot be parsed (Req 6.6).
 * Never throws.
 *
 * Platform strategies (design.md "5. Agent Intake API"):
 *  - macOS (`darwin`): `networksetup -getairportnetwork <iface>`, which prints
 *    `Current Wi-Fi Network: <ssid>`. The Wi-Fi interface is typically `en0`;
 *    the legacy `airport -I` tool has been removed on recent macOS, so
 *    `networksetup` is the portable choice.
 *  - Linux: `iwgetid -r` prints just the SSID; if that is unavailable we fall
 *    back to `nmcli -t -f active,ssid dev wifi`, taking the SSID of the active
 *    row (`yes:<ssid>`).
 *  - Windows (`win32`): `netsh wlan show interfaces`, parsing the `SSID` line
 *    (taking care not to match `BSSID`).
 *
 * Because different hosts have different tools, each candidate command is tried
 * in order and the first that yields a non-empty SSID wins. All errors are
 * swallowed.
 *
 * @param run - Injected command runner (real subprocess in production, fake in tests).
 * @param platform - The platform id; defaults to the current `os.platform()`.
 * @returns The connected SSID, or `''` when unavailable.
 */
export async function collectSsid(
  run: CommandRunner,
  platform: NodeJS.Platform = os.platform(),
): Promise<string> {
  const tryRun = async (
    command: string,
    args: readonly string[],
    parse: (stdout: string) => string,
  ): Promise<string> => {
    try {
      const stdout = await run(command, args);
      if (typeof stdout !== 'string') return '';
      const ssid = parse(stdout).trim();
      return ssid;
    } catch {
      return '';
    }
  };

  if (platform === 'darwin') {
    return tryRun(
      'networksetup',
      ['-getairportnetwork', 'en0'],
      parseMacNetworksetup,
    );
  }

  if (platform === 'win32') {
    return tryRun('netsh', ['wlan', 'show', 'interfaces'], parseWindowsNetsh);
  }

  // Treat everything else as Linux-like: prefer iwgetid, then nmcli.
  const fromIwgetid = await tryRun('iwgetid', ['-r'], (s) => s);
  if (fromIwgetid !== '') return fromIwgetid;
  return tryRun(
    'nmcli',
    ['-t', '-f', 'active,ssid', 'dev', 'wifi'],
    parseNmcli,
  );
}

/**
 * Parse `networksetup -getairportnetwork <iface>` output.
 *
 * Success looks like `Current Wi-Fi Network: <ssid>`. When Wi-Fi is off or not
 * associated, the tool prints something like
 * `You are not associated with an AirPort network.`, which contains no colon
 * prefix we recognize, so we return `''`.
 */
export function parseMacNetworksetup(stdout: string): string {
  const marker = 'Current Wi-Fi Network:';
  const line = stdout
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l.startsWith(marker));
  if (!line) return '';
  return line.slice(marker.length).trim();
}

/**
 * Parse `nmcli -t -f active,ssid dev wifi` output. Rows are `active:ssid`,
 * e.g. `yes:MyNetwork` / `no:OtherNetwork`. Returns the SSID of the first
 * active row, or `''`.
 */
export function parseNmcli(stdout: string): string {
  for (const raw of stdout.split('\n')) {
    const line = raw.trim();
    if (line === '') continue;
    // Fields are colon-separated; escaped colons within values are rare for
    // SSIDs, so a simple split on the first colon is sufficient here.
    const sep = line.indexOf(':');
    if (sep < 0) continue;
    const active = line.slice(0, sep);
    const ssid = line.slice(sep + 1);
    if (active === 'yes' && ssid.trim() !== '') return ssid.trim();
  }
  return '';
}

/**
 * Parse `netsh wlan show interfaces` output. The associated network's SSID is
 * on a line like `    SSID                   : MyNetwork`. We must avoid the
 * `BSSID` line (the AP's MAC), so we match a line whose key is exactly `SSID`.
 */
export function parseWindowsNetsh(stdout: string): string {
  for (const raw of stdout.split('\n')) {
    const line = raw.trim();
    // Match "SSID : value" but not "BSSID : value".
    const m = /^SSID\s*:\s*(.+)$/i.exec(line);
    if (m && m[1] !== undefined) {
      const ssid = m[1].trim();
      if (ssid !== '') return ssid;
    }
  }
  return '';
}

/**
 * The full set of telemetry fields the agent submits (Req 6.2). Mirrors the
 * intake body's telemetry fields; each is `''` when unavailable (Req 6.6).
 */
export interface CollectedTelemetry {
  ssid: string;
  network_info: string;
  os_info: string;
}

/**
 * Run all collectors and assemble the telemetry payload (Req 6.2, 6.6).
 *
 * Each field is collected independently; an unavailable field is submitted as
 * `''` while the remaining fields are still collected and submitted (Req 6.6).
 * This orchestration never throws.
 *
 * @param run - Injected command runner used by the SSID collector.
 * @param platform - Platform id; defaults to the current `os.platform()`.
 */
export async function collectTelemetry(
  run: CommandRunner,
  platform: NodeJS.Platform = os.platform(),
): Promise<CollectedTelemetry> {
  const ssid = await collectSsid(run, platform);
  const network_info = collectNetworkInfo();
  const os_info = formatOsInfo(collectOsInfo());
  return { ssid, network_info, os_info };
}
