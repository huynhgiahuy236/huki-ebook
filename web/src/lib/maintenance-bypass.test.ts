// @vitest-environment node

import { afterEach, describe, expect, it } from 'vitest';
import {
  createMaintenanceBypassToken,
  getMaintenanceBypassKey,
  verifyMaintenanceBypassToken,
} from './maintenance-bypass';

const secret = 'test-only-maintenance-bypass-secret-with-more-than-32-bytes';
const originalSecret = process.env.MAINTENANCE_BYPASS_KEY;

afterEach(() => {
  if (originalSecret === undefined) {
    delete process.env.MAINTENANCE_BYPASS_KEY;
  } else {
    process.env.MAINTENANCE_BYPASS_KEY = originalSecret;
  }
});

describe('maintenance bypass tokens', () => {
  it('accepts a valid token and rejects tampered or expired tokens', async () => {
    const now = Date.parse('2026-01-01T00:00:00.000Z');
    const token = await createMaintenanceBypassToken(secret, now);
    const [expiresAt, nonce, signature] = token.split('.');
    const tampered = `${Number(expiresAt) + 1}.${nonce}.${signature}`;

    await expect(verifyMaintenanceBypassToken(token, secret, now + 1_000)).resolves.toBe(true);
    await expect(verifyMaintenanceBypassToken(tampered, secret, now + 1_000)).resolves.toBe(false);
    await expect(
      verifyMaintenanceBypassToken(token, secret, now + 25 * 60 * 60 * 1_000),
    ).resolves.toBe(false);
    await expect(verifyMaintenanceBypassToken(token, `${secret}-wrong`, now)).resolves.toBe(false);
  });

  it('disables bypass for missing or weak server secrets', () => {
    delete process.env.MAINTENANCE_BYPASS_KEY;
    expect(getMaintenanceBypassKey()).toBeNull();

    process.env.MAINTENANCE_BYPASS_KEY = 'replace-me';
    expect(getMaintenanceBypassKey()).toBeNull();

    process.env.MAINTENANCE_BYPASS_KEY = secret;
    expect(getMaintenanceBypassKey()).toBe(secret);
  });
});
