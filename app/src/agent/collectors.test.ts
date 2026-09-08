import { describe, it, expect } from 'vitest';
import {
  collectOsInfo,
  formatOsInfo,
  collectNetworkInfo,
  collectSsid,
  collectTelemetry,
  parseMacNetworksetup,
  parseNmcli,
  parseWindowsNetsh,
  type CommandRunner,
} from './collectors.js';

/**
 * Unit tests for the Telemetry_Agent collectors (Task 16.3, Req 6.2, 6.6).
 *
 * The key contract under test: every collector returns `''` when its value is
 * unavailable and NEVER throws, so the agent can submit unavailable fields as
 * empty and continue with the rest (Req 6.6). The command-runner seam lets us
 * drive SSID success/failure without spawning a real subprocess.
 */

/** A runner that always rejects — models a missing tool / non-zero exit. */
const failingRunner: CommandRunner = async () => {
  throw new Error('command not found');
};

/** A runner that resolves with a fixed stdout regardless of input. */
function fixedRunner(stdout: string): CommandRunner {
  return async () => stdout;
}

describe('collectOsInfo / formatOsInfo (Req 6.2)', () => {
  it('collects platform/release/arch/hostname as strings', () => {
    const info = collectOsInfo();
    expect(typeof info.platform).toBe('string');
    expect(typeof info.release).toBe('string');
    expect(typeof info.arch).toBe('string');
    expect(typeof info.hostname).toBe('string');
  });

  it('formats a populated OsInfo into a single readable line', () => {
    const line = formatOsInfo({
      platform: 'darwin',
      release: '24.1.0',
      arch: 'arm64',
      hostname: 'mymac',
    });
    expect(line).toBe('darwin 24.1.0 (arm64) host=mymac');
  });

  it('returns "" when every OS field is empty (Req 6.6)', () => {
    const line = formatOsInfo({ platform: '', release: '', arch: '', hostname: '' });
    expect(line).toBe('');
  });
});

describe('collectNetworkInfo (Req 6.2, 6.6)', () => {
  it('never throws and returns a string', () => {
    const out = collectNetworkInfo();
    expect(typeof out).toBe('string');
  });
});

describe('collectSsid (Req 6.2, 6.6)', () => {
  it('parses SSID on macOS via networksetup', async () => {
    const runner = fixedRunner('Current Wi-Fi Network: TXST-WiFi\n');
    const ssid = await collectSsid(runner, 'darwin');
    expect(ssid).toBe('TXST-WiFi');
  });

  it('parses SSID on Windows via netsh (not BSSID)', async () => {
    const stdout = [
      '    Name                   : Wi-Fi',
      '    State                  : connected',
      '    SSID                   : CampusNet',
      '    BSSID                  : 00:11:22:33:44:55',
    ].join('\n');
    const ssid = await collectSsid(fixedRunner(stdout), 'win32');
    expect(ssid).toBe('CampusNet');
  });

  it('parses SSID on Linux via iwgetid', async () => {
    const ssid = await collectSsid(fixedRunner('HomeNetwork\n'), 'linux');
    expect(ssid).toBe('HomeNetwork');
  });

  it('returns "" (never throws) when the platform command fails (Req 6.6)', async () => {
    await expect(collectSsid(failingRunner, 'darwin')).resolves.toBe('');
    await expect(collectSsid(failingRunner, 'win32')).resolves.toBe('');
    await expect(collectSsid(failingRunner, 'linux')).resolves.toBe('');
  });

  it('returns "" when macOS reports no association', async () => {
    const runner = fixedRunner('You are not associated with an AirPort network.\n');
    expect(await collectSsid(runner, 'darwin')).toBe('');
  });

  it('falls back to nmcli on Linux when iwgetid yields nothing', async () => {
    // iwgetid returns empty, nmcli returns an active row.
    let call = 0;
    const runner: CommandRunner = async (command) => {
      call++;
      if (command === 'iwgetid') return '';
      if (command === 'nmcli') return 'no:Other\nyes:ActiveNet\n';
      return '';
    };
    const ssid = await collectSsid(runner, 'linux');
    expect(ssid).toBe('ActiveNet');
    expect(call).toBeGreaterThanOrEqual(2);
  });
});

describe('parsers', () => {
  it('parseMacNetworksetup extracts the SSID', () => {
    expect(parseMacNetworksetup('Current Wi-Fi Network: My Net\n')).toBe('My Net');
    expect(parseMacNetworksetup('garbage')).toBe('');
  });

  it('parseNmcli returns the active row SSID only', () => {
    expect(parseNmcli('no:A\nyes:B\nno:C')).toBe('B');
    expect(parseNmcli('no:A\nno:C')).toBe('');
    expect(parseNmcli('')).toBe('');
  });

  it('parseWindowsNetsh ignores BSSID and returns SSID', () => {
    expect(parseWindowsNetsh('    BSSID : xx\n    SSID : Real\n')).toBe('Real');
    expect(parseWindowsNetsh('    BSSID : xx\n')).toBe('');
  });
});

describe('collectTelemetry (Req 6.2, 6.6)', () => {
  it('assembles all fields; SSID unavailable -> "" while others still collect', async () => {
    const telemetry = await collectTelemetry(failingRunner, 'darwin');
    expect(telemetry.ssid).toBe(''); // unavailable, submitted empty (Req 6.6)
    expect(typeof telemetry.network_info).toBe('string');
    expect(typeof telemetry.os_info).toBe('string');
  });

  it('includes a parsed SSID when the command succeeds', async () => {
    const telemetry = await collectTelemetry(
      fixedRunner('Current Wi-Fi Network: LabWiFi\n'),
      'darwin',
    );
    expect(telemetry.ssid).toBe('LabWiFi');
  });
});
