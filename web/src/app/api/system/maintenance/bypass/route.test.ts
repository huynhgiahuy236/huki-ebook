// @vitest-environment node

import { afterEach, describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import {
  DELETE,
  GET,
  POST,
} from './route';
import { MAINTENANCE_BYPASS_COOKIE_NAME } from '@/lib/maintenance-bypass';

const secret = 'test-only-maintenance-bypass-secret-with-more-than-32-bytes';
const originalSecret = process.env.MAINTENANCE_BYPASS_KEY;
const url = 'http://localhost/api/system/maintenance/bypass';

afterEach(() => {
  if (originalSecret === undefined) {
    delete process.env.MAINTENANCE_BYPASS_KEY;
  } else {
    process.env.MAINTENANCE_BYPASS_KEY = originalSecret;
  }
});

describe('maintenance bypass API', () => {
  it('fails closed when no strong server key is configured', async () => {
    delete process.env.MAINTENANCE_BYPASS_KEY;
    const response = await POST(new NextRequest(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key: 'old-default-key' }),
    }));

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      success: false,
      code: 'MAINTENANCE_BYPASS_NOT_CONFIGURED',
    });
  });

  it('sets only a signed HttpOnly cookie after validating the key', async () => {
    process.env.MAINTENANCE_BYPASS_KEY = secret;
    const response = await POST(new NextRequest(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key: secret }),
    }));
    const token = response.cookies.get(MAINTENANCE_BYPASS_COOKIE_NAME)?.value;

    expect(response.status).toBe(200);
    expect(token).toBeTruthy();
    expect(response.headers.get('set-cookie')).toMatch(/HttpOnly/i);

    const status = await GET(new NextRequest(url, {
      headers: { cookie: `${MAINTENANCE_BYPASS_COOKIE_NAME}=${token}` },
    }));
    expect(await status.json()).toMatchObject({
      data: { configured: true, authorized: true },
    });
  });

  it('does not trust an arbitrary non-empty bypass cookie', async () => {
    process.env.MAINTENANCE_BYPASS_KEY = secret;
    const response = await GET(new NextRequest(url, {
      headers: { cookie: `${MAINTENANCE_BYPASS_COOKIE_NAME}=forged` },
    }));

    expect(await response.json()).toMatchObject({
      data: { configured: true, authorized: false },
    });
  });

  it('clears the bypass cookie on logout', async () => {
    const response = await DELETE();

    expect(response.headers.get('set-cookie')).toMatch(/Max-Age=0/i);
    expect(response.headers.get('set-cookie')).toMatch(/HttpOnly/i);
  });
});
