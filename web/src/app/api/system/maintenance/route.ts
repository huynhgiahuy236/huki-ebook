import { NextRequest, NextResponse } from 'next/server';

const GATEWAY_URL =
  process.env.API_GATEWAY_URL ||
  process.env.NEXT_PUBLIC_GATEWAY_URL ||
  'http://localhost:3000';

function getForwardHeaders(req: NextRequest): Headers {
  const headers = new Headers({ 'Content-Type': 'application/json' });
  let authorization = req.headers.get('authorization');
  if (!authorization) {
    const cookieToken = req.cookies.get('huki_access_token')?.value;
    if (cookieToken) authorization = `Bearer ${cookieToken}`;
  }
  if (authorization) headers.set('authorization', authorization);

  const cookie = req.headers.get('cookie');
  if (cookie) headers.set('cookie', cookie);
  return headers;
}

function setMaintenanceCookie(response: NextResponse, body: string): void {
  try {
    const payload = JSON.parse(body) as { data?: { isActive?: unknown } };
    if (typeof payload.data?.isActive !== 'boolean') return;

    response.cookies.set('huki_maintenance_active', payload.data.isActive ? '1' : '0', {
      path: '/',
      maxAge: 24 * 60 * 60,
      sameSite: 'lax',
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
    });
  } catch {
    // Non-JSON upstream errors are returned unchanged.
  }
}

async function forwardRequest(req: NextRequest, method: 'GET' | 'POST'): Promise<NextResponse> {
  let body: string | undefined;
  if (method === 'POST') {
    body = await req.text();
  }

  try {
    const upstream = await fetch(`${GATEWAY_URL}/api/v1/system/maintenance`, {
      method,
      headers: getForwardHeaders(req),
      body,
      cache: 'no-store',
    });
    const responseBody = await upstream.text();
    const response = new NextResponse(responseBody, {
      status: upstream.status,
      headers: {
        'Cache-Control': 'no-store',
        'Content-Type': upstream.headers.get('content-type') || 'application/json',
      },
    });

    if (upstream.ok) setMaintenanceCookie(response, responseBody);
    return response;
  } catch (error) {
    console.error('[MaintenanceAPI] Gateway request failed.', error);
    return NextResponse.json(
      {
        status: 'error',
        statusCode: 503,
        success: false,
        code: 'MAINTENANCE_BACKEND_UNAVAILABLE',
        message: 'Maintenance service is temporarily unavailable.',
      },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  return forwardRequest(req, 'GET');
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  return forwardRequest(req, 'POST');
}
