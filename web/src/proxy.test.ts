// @vitest-environment node

import { afterEach, describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { proxy } from './proxy';
import {
  createMaintenanceBypassToken,
  MAINTENANCE_BYPASS_COOKIE_NAME,
} from './lib/maintenance-bypass';

const secret = 'test-only-maintenance-bypass-secret-with-more-than-32-bytes';
const originalSecret = process.env.MAINTENANCE_BYPASS_KEY;

afterEach(() => {
  if (originalSecret === undefined) {
    delete process.env.MAINTENANCE_BYPASS_KEY;
  } else {
    process.env.MAINTENANCE_BYPASS_KEY = originalSecret;
  }
});

describe('Next maintenance proxy gate', () => {
  it('redirects when the bypass cookie is forged', async () => {
    process.env.MAINTENANCE_BYPASS_KEY = secret;
    const request = new NextRequest('http://localhost/books', {
      headers: {
        cookie: `huki_maintenance_active=1; ${MAINTENANCE_BYPASS_COOKIE_NAME}=forged`,
      },
    });

    const response = await proxy(request);

    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toBe('http://localhost/maintenance');
  });

  it('allows a request with a valid signed bypass token', async () => {
    process.env.MAINTENANCE_BYPASS_KEY = secret;
    const token = await createMaintenanceBypassToken(secret);
    const request = new NextRequest('http://localhost/books', {
      headers: {
        cookie: `huki_maintenance_active=1; ${MAINTENANCE_BYPASS_COOKIE_NAME}=${token}`,
      },
    });

    const response = await proxy(request);

    expect(response.headers.get('x-middleware-next')).toBe('1');
  });
});
