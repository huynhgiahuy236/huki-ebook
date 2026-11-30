// @vitest-environment node

import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { GET, POST } from './route';

const url = 'http://localhost/api/system/maintenance';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('maintenance API proxy', () => {
  it('returns an explicit 503 when the gateway is unavailable', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('gateway offline')));

    const response = await GET(new NextRequest(url));

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      success: false,
      code: 'MAINTENANCE_BACKEND_UNAVAILABLE',
    });
  });

  it('preserves upstream authorization failures instead of returning success', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ status: 'error', code: 'AUTH_TOKEN_MISSING' }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      }),
    ));

    const response = await POST(new NextRequest(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ isActive: true }),
    }));

    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({
      status: 'error',
      code: 'AUTH_TOKEN_MISSING',
    });
    expect(response.headers.get('set-cookie')).toBeNull();
  });

  it('sets the maintenance navigation cookie only from a successful backend response', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      new Response(JSON.stringify({
        status: 'success',
        data: { isActive: true },
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    ));

    const response = await GET(new NextRequest(url));

    expect(response.cookies.get('huki_maintenance_active')?.value).toBe('1');
    expect(response.headers.get('set-cookie')).toMatch(/HttpOnly/i);
  });
});
