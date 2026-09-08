import { describe, it, expect } from 'vitest';
import {
  isEntraConfigPresent,
  parseAuthMode,
  resolveEntraConfig,
} from './config.js';

/**
 * Unit tests for Entra config resolution (Task 8.1).
 * Requirements: 5.10.
 */
describe('isEntraConfigPresent', () => {
  const full = {
    ENTRA_CLIENT_ID: 'c',
    ENTRA_TENANT_ID: 't',
    ENTRA_REDIRECT_URI: 'https://x/cb',
    AUTH_REQUIRED: 'true',
  };

  it('is true when all four Entra vars are present and non-empty', () => {
    expect(isEntraConfigPresent(full)).toBe(true);
  });

  it('is false when any Entra var is missing', () => {
    expect(isEntraConfigPresent({ ...full, ENTRA_CLIENT_ID: undefined })).toBe(false);
    expect(isEntraConfigPresent({ ...full, ENTRA_TENANT_ID: undefined })).toBe(false);
    expect(isEntraConfigPresent({ ...full, ENTRA_REDIRECT_URI: undefined })).toBe(false);
    expect(isEntraConfigPresent({ ...full, AUTH_REQUIRED: undefined })).toBe(false);
  });

  it('treats whitespace-only values as absent', () => {
    expect(isEntraConfigPresent({ ...full, ENTRA_CLIENT_ID: '   ' })).toBe(false);
  });
});

describe('parseAuthMode', () => {
  it('maps false-ish values to optional', () => {
    for (const v of ['false', 'FALSE', '0', 'no', ' false ']) {
      expect(parseAuthMode(v)).toBe('optional');
    }
  });

  it('maps everything else (incl. "true") to required, failing safe', () => {
    for (const v of ['true', 'TRUE', '1', 'yes', 'anything']) {
      expect(parseAuthMode(v)).toBe('required');
    }
  });
});

describe('resolveEntraConfig', () => {
  it('resolves and trims the typed config', () => {
    const cfg = resolveEntraConfig({
      ENTRA_CLIENT_ID: ' client ',
      ENTRA_TENANT_ID: ' tenant ',
      ENTRA_REDIRECT_URI: ' https://x/cb ',
      AUTH_REQUIRED: 'false',
    });
    expect(cfg).toEqual({
      clientId: 'client',
      tenantId: 'tenant',
      redirectUri: 'https://x/cb',
      authMode: 'optional',
    });
  });

  it('throws when the config is incomplete', () => {
    expect(() => resolveEntraConfig({ ENTRA_CLIENT_ID: 'c' })).toThrow();
  });
});
