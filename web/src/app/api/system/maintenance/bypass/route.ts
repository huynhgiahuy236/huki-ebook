import { NextResponse, NextRequest } from 'next/server';
import {
  createMaintenanceBypassToken,
  getMaintenanceBypassKey,
  MAINTENANCE_BYPASS_COOKIE_NAME,
  matchesMaintenanceBypassKey,
  verifyMaintenanceBypassToken,
} from '@/lib/maintenance-bypass';

const cookieOptions = {
  path: '/',
  maxAge: 24 * 60 * 60,
  sameSite: 'lax' as const,
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
};

function jsonResponse(body: object, status = 200): NextResponse {
  return NextResponse.json(body, {
    status,
    headers: { 'Cache-Control': 'no-store' },
  });
}

export async function GET(req: NextRequest) {
  const secret = getMaintenanceBypassKey();
  const token = req.cookies.get(MAINTENANCE_BYPASS_COOKIE_NAME)?.value;
  let authorized = false;
  if (secret && token) {
    try {
      authorized = await verifyMaintenanceBypassToken(token, secret);
    } catch (error) {
      console.error('[MaintenanceBypass] Failed to verify bypass session.', error);
      return jsonResponse(
        { success: false, code: 'BYPASS_VERIFICATION_FAILED', message: 'Không thể xác thực phiên lúc này.' },
        500,
      );
    }
  }

  return jsonResponse({
    success: true,
    data: { configured: Boolean(secret), authorized },
  });
}

export async function POST(req: NextRequest) {
  const secret = getMaintenanceBypassKey();
  if (!secret) {
    return jsonResponse(
      {
        success: false,
        code: 'MAINTENANCE_BYPASS_NOT_CONFIGURED',
        message: 'Maintenance bypass is not configured on this server.',
      },
      503,
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonResponse(
      { success: false, code: 'INVALID_REQUEST', message: 'A JSON request body is required.' },
      400,
    );
  }

  const candidate = body && typeof body === 'object' && !Array.isArray(body)
    ? (body as { key?: unknown }).key
    : undefined;
  if (typeof candidate !== 'string' || !candidate.trim()) {
    return jsonResponse(
      { success: false, code: 'INVALID_REQUEST', message: 'A bypass key is required.' },
      400,
    );
  }

  try {
    if (!await matchesMaintenanceBypassKey(candidate.trim(), secret)) {
      return jsonResponse(
        { success: false, code: 'INVALID_BYPASS_KEY', message: 'Khóa Bypass quản trị không hợp lệ.' },
        403,
      );
    }

    const token = await createMaintenanceBypassToken(secret);
    const response = jsonResponse({
      success: true,
      message: 'Xác thực Khóa Bypass thành công.',
    });
    response.cookies.set(MAINTENANCE_BYPASS_COOKIE_NAME, token, cookieOptions);
    return response;
  } catch (error) {
    console.error('[MaintenanceBypass] Failed to validate bypass credentials.', error);
    return jsonResponse(
      { success: false, code: 'BYPASS_VERIFICATION_FAILED', message: 'Không thể xác thực khóa lúc này.' },
      500,
    );
  }
}

export async function DELETE() {
  const response = jsonResponse({
    success: true,
    message: 'Đã xóa quyền Bypass',
  });

  response.cookies.set(MAINTENANCE_BYPASS_COOKIE_NAME, '', {
    path: '/',
    maxAge: 0,
    expires: new Date(0),
    sameSite: 'lax',
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
  });

  return response;
}
