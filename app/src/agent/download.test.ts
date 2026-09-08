import { describe, it, expect } from 'vitest';
import {
  agentDownloadInfo,
  AGENT_DOWNLOAD_PATH,
  AGENT_DOWNLOAD_FILENAME,
} from './download.js';

describe('agentDownloadInfo (Task 16.4, Req 6.1)', () => {
  it('embeds the test_result_id in the run command and points the URL at the download route', () => {
    const info = agentDownloadInfo(42, 'https://portal.example');

    expect(info.testResultId).toBe(42);
    expect(info.downloadUrl).toBe('https://portal.example/agent/download');
    expect(info.runCommand).toContain('--id 42');
    expect(info.runCommand).toContain('--url https://portal.example');
    expect(info.runCommand).toContain(AGENT_DOWNLOAD_FILENAME);
  });

  it('tolerates a trailing slash on the base URL without doubling', () => {
    const info = agentDownloadInfo(7, 'https://portal.example/');
    expect(info.downloadUrl).toBe(`https://portal.example${AGENT_DOWNLOAD_PATH}`);
    expect(info.runCommand).toContain('--url https://portal.example');
    expect(info.downloadUrl).not.toContain('//agent');
  });

  it('produces a root-relative URL when no base URL is supplied', () => {
    const info = agentDownloadInfo(99);
    expect(info.downloadUrl).toBe(AGENT_DOWNLOAD_PATH);
    expect(info.runCommand).toContain('--id 99');
  });

  it('embeds different ids distinctly', () => {
    expect(agentDownloadInfo(1, 'https://p').runCommand).toContain('--id 1');
    expect(agentDownloadInfo(2, 'https://p').runCommand).toContain('--id 2');
  });
});
