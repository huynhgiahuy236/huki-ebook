export type RouteTier = 'PUBLIC' | 'AUTHENTICATED' | 'SELLER' | 'ADMIN' | 'SHIPPER';

export const ADMIN_ROLES = new Set(['PLATFORM_ADMIN', 'ADMIN', 'SUPER_ADMIN']);
export const SELLER_ROLES = new Set([
  'SELLER',
  'BUSINESS',
  'BUSINESS_OWNER',
  'BUSINESS_STAFF',
  'PLATFORM_ADMIN',
  'ADMIN',
  'SUPER_ADMIN',
]);
export const SHIPPER_ROLES = new Set([
  'DELIVERY_STAFF',
  'SHIPPER',
  'PLATFORM_ADMIN',
  'ADMIN',
  'SUPER_ADMIN',
]);

/**
 * Strips global prefix (/api/v1) and query strings to get a normalized path.
 * Normalizes trailing slashes, duplicate slashes, and case-insensitivity.
 */
export function normalizePath(originalUrl: string): string {
  const pathWithoutQuery = originalUrl.split('?')[0];
  // 1. Collapse duplicate slashes first
  const collapsed = pathWithoutQuery.replace(/\/+/g, '/');
  // 2. Strip /api/v1 prefix (case-insensitive)
  let stripped = collapsed.replace(/^\/api\/v1/i, '');
  if (!stripped.startsWith('/')) stripped = '/' + stripped;
  // 3. Strip trailing slash if longer than 1 character
  if (stripped.length > 1 && stripped.endsWith('/')) {
    stripped = stripped.slice(0, -1);
  }
  return stripped;
}

/**
 * Detects whether a path targets an internal service-to-service endpoint.
 */
export function isInternalRoute(originalUrl: string): boolean {
  const norm = normalizePath(originalUrl).toLowerCase();
  return (
    norm === '/internal' ||
    norm.startsWith('/internal/') ||
    norm.includes('/internal/') ||
    norm.endsWith('/internal')
  );
}

/**
 * Detects whether a path is an external payment or logistics webhook endpoint.
 */
export function isPaymentWebhookRoute(originalUrl: string): boolean {
  const norm = normalizePath(originalUrl).toLowerCase();
  return (
    norm === '/payments/webhook' ||
    norm.startsWith('/payments/webhook') ||
    norm === '/payments/webhooks' ||
    norm.startsWith('/payments/webhooks/') ||
    norm === '/callbacks' ||
    norm.startsWith('/callbacks/') ||
    norm === '/shipping/callbacks' ||
    norm.startsWith('/shipping/callbacks/')
  );
}

/**
 * Classifies an incoming request by HTTP method and normalized path into security tiers.
 */
export function classifyRoute(method: string, originalUrl: string): RouteTier {
  const normPath = normalizePath(originalUrl);
  const upperMethod = method.toUpperCase();

  // Public system maintenance & broadcast checks
  if (
    normPath === '/system/maintenance' ||
    normPath.startsWith('/system/maintenance') ||
    normPath === '/system-maintenance' ||
    normPath.startsWith('/system-maintenance/') ||
    normPath === '/maintenance' ||
    normPath.startsWith('/maintenance/') ||
    normPath === '/broadcast-notifications' ||
    normPath.startsWith('/broadcast-notifications') ||
    normPath === '/seller/feature-flags' ||
    normPath.startsWith('/seller/feature-flags') ||
    normPath === '/seller-features' ||
    normPath.startsWith('/seller-features') ||
    normPath === '/seller/penalties' ||
    normPath.startsWith('/seller/penalties') ||
    normPath === '/seller-penalties' ||
    normPath.startsWith('/seller-penalties')
  ) {
    if (upperMethod === 'GET' || upperMethod === 'HEAD') {
      return 'PUBLIC';
    }
  }

  // 0. WebSocket Socket.IO handshake is always PUBLIC
  if (normPath === '/socket.io' || normPath.startsWith('/socket.io')) {
    return 'PUBLIC';
  }

  // Public client telemetry analytics events
  if (
    normPath === '/events' ||
    normPath.startsWith('/events/') ||
    normPath === '/analytics/events' ||
    normPath.startsWith('/analytics/events/')
  ) {
    return 'PUBLIC';
  }

  // 1. Health checks & Swagger documentation are always PUBLIC
  if (
    normPath === '/health' ||
    normPath.startsWith('/health/') ||
    normPath === '/openapi.json' ||
    normPath === '/api/openapi.json' ||
    normPath.startsWith('/docs') ||
    normPath.startsWith('/api/docs')
  ) {
    return 'PUBLIC';
  }

  // 2. Authentication public endpoints
  if (
    normPath === '/auth/login' ||
    normPath === '/auth/register' ||
    normPath === '/auth/refresh' ||
    normPath === '/auth/forgot-password' ||
    normPath === '/auth/reset-password' ||
    normPath === '/auth/verify-email' ||
    normPath === '/auth/resend-verification' ||
    normPath === '/auth/verify-reset-token' ||
    normPath.startsWith('/auth/google') ||
    normPath === '/chat/ai' ||
    normPath.startsWith('/chat/ai')
  ) {
    return 'PUBLIC';
  }

  // 3. Webhooks & Callbacks from external payment/logistics providers
  if (
    normPath === '/callbacks' ||
    normPath.startsWith('/callbacks/') ||
    normPath === '/shipping/callbacks' ||
    normPath.startsWith('/shipping/callbacks/') ||
    normPath === '/payments/webhook' ||
    normPath.startsWith('/payments/webhook') ||
    normPath === '/payments/webhooks' ||
    normPath.startsWith('/payments/webhooks/')
  ) {
    return 'PUBLIC';
  }

  // 4. ADMIN Routes: Dedicated admin prefixes & endpoints (BUG-MOD07-01, BUG-MOD07-08)
  if (
    normPath === '/admin' ||
    normPath.startsWith('/admin/') ||
    normPath.includes('/admin/') ||
    normPath.endsWith('/admin') ||
    normPath === '/moderation' ||
    (normPath.startsWith('/moderation/') && !normPath.endsWith('/report')) ||
    normPath.startsWith('/businesses/admin') ||
    normPath.startsWith('/stores/admin') ||
    normPath.startsWith('/users/admin') ||
    normPath.startsWith('/ledger/admin') ||
    normPath.startsWith('/wallet/admin') ||
    normPath.startsWith('/payout/admin') ||
    normPath.startsWith('/sanctions') ||
    ((normPath === '/broadcast-notifications' || normPath.startsWith('/broadcast-notifications')) && (upperMethod === 'POST' || upperMethod === 'DELETE')) ||
    (
      (
        normPath.startsWith('/system/maintenance') ||
        normPath === '/system-maintenance' ||
        normPath.startsWith('/system-maintenance/') ||
        normPath === '/maintenance' ||
        normPath.startsWith('/maintenance/')
      ) &&
      upperMethod !== 'GET' &&
      upperMethod !== 'HEAD'
    )
  ) {
    return 'ADMIN';
  }

  // 5. SELLER Routes: Dedicated seller prefixes & seller store/catalog management
  if (
    normPath === '/seller' ||
    normPath.startsWith('/seller/') ||
    normPath.startsWith('/flash-sales/seller') ||
    normPath.startsWith('/discounts/seller')
  ) {
    return 'SELLER';
  }

  // 5b. SHIPPER Routes: Dedicated delivery and shipper operations
  if (
    normPath.startsWith('/orders/shipper') ||
    normPath.startsWith('/delivery-staff') ||
    normPath.startsWith('/shipments/delivery')
  ) {
    return 'SHIPPER';
  }

  // Mutations to book reviews require standard customer authentication (not SELLER)
  if (
    normPath.includes('/reviews') &&
    ['POST', 'PUT', 'PATCH', 'DELETE'].includes(upperMethod)
  ) {
    return 'AUTHENTICATED';
  }

  // Mutations to books catalog require SELLER role (user book reports are allowed publicly)
  if (
    (normPath === '/books' || normPath.startsWith('/books/')) &&
    ['POST', 'PUT', 'PATCH', 'DELETE'].includes(upperMethod)
  ) {
    if (normPath.endsWith('/report')) {
      return 'PUBLIC';
    }
    return 'SELLER';
  }

  // 6. Public read-only catalog, browsing, and content
  if (normPath === '/discounts/batch-active' && upperMethod === 'POST') {
    return 'PUBLIC';
  }

  if (upperMethod === 'GET' || upperMethod === 'HEAD') {
    if (
      normPath.startsWith('/catalog') ||
      normPath.startsWith('/categories') ||
      normPath.startsWith('/authors') ||
      normPath.startsWith('/publishers') ||
      normPath.startsWith('/issuing-companies') ||
      normPath.startsWith('/translators') ||
      normPath.startsWith('/banners') ||
      normPath.startsWith('/discounts/active') ||
      normPath.startsWith('/analytics/recommendations/similar') ||
      normPath === '/vouchers' ||
      normPath === '/ai-audio/plans' ||
      normPath.startsWith('/ai-audio/plans') ||
      (normPath.startsWith('/reviews') &&
        !normPath.startsWith('/reviews/me') &&
        !normPath.startsWith('/reviews/seller')) ||
      /^\/stores\/[^/]+\/reviews/.test(normPath) ||
      /^\/books\/[^/]+\/reviews/.test(normPath) ||
      normPath === '/shipping/rates' ||
      normPath === '/shipping/methods' ||
      normPath === '/affiliate/program' ||
      normPath === '/affiliate/code-availability' ||
      normPath === '/affiliate/catalog' ||
      normPath.startsWith('/affiliate/resolve/') ||
      normPath.startsWith('/affiliate/books/') ||
      normPath.startsWith('/r/')
    ) {
      return 'PUBLIC';
    }

    // Public businesses & stores storefront endpoints (GET only; POST/PATCH/DELETE require auth)
    if (
      method === 'GET' &&
      (normPath === '/businesses' || normPath.startsWith('/businesses/')) &&
      !normPath.startsWith('/businesses/admin') &&
      !normPath.startsWith('/businesses/my') &&
      !normPath.startsWith('/businesses/following') &&
      !normPath.includes('/follow')
    ) {
      return 'PUBLIC';
    }

    if (
      method === 'GET' &&
      (normPath === '/stores' || normPath.startsWith('/stores/')) &&
      !normPath.startsWith('/stores/admin') &&
      !normPath.startsWith('/stores/my')
    ) {
      return 'PUBLIC';
    }

    // Public books detail/list, excluding protected reader/forensic/digital endpoints
    if (
      (normPath === '/books' || normPath.startsWith('/books/')) &&
      !normPath.includes('/digital') &&
      !normPath.includes('/forensics') &&
      !normPath.includes('/read')
    ) {
      return 'PUBLIC';
    }

    // Public flash sales promotions
    if (normPath.startsWith('/flash-sales') && !normPath.startsWith('/flash-sales/seller')) {
      return 'PUBLIC';
    }
  }

  // 7. Everything else requires authenticated access
  return 'AUTHENTICATED';
}
