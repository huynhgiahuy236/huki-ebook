import type { NextConfig } from "next";

const GATEWAY_URL =
  process.env.API_GATEWAY_URL ||
  process.env.NEXT_PUBLIC_GATEWAY_URL ||
  'http://localhost:3000';

const nextConfig: NextConfig = {
  poweredByHeader: false,
  compress: true,
  serverExternalPackages: ['canvas', 'pdfjs-dist'],
  async headers() {
    return [
      {
        source: '/fonts/:path*',
        headers: [
          { key: 'Cache-Control', value: 'public, max-age=31536000, immutable' },
        ],
      },
      {
        source: '/banners/:path*',
        headers: [
          { key: 'Cache-Control', value: 'public, max-age=604800, stale-while-revalidate=86400' },
        ],
      },
    ];
  },
  async rewrites() {
    return [
      {
        source: '/api/v1/:path*',
        destination: `${GATEWAY_URL}/api/v1/:path*`,
      },
      {
        source: '/api/analytics/:path*',
        destination: `${GATEWAY_URL}/api/v1/analytics/:path*`,
      },
      {
        source: '/api/docs/:path*',
        destination: `${GATEWAY_URL}/api/docs/:path*`,
      },
      {
        source: '/api/openapi.json',
        destination: `${GATEWAY_URL}/api/openapi.json`,
      },
    ];
  },
  async redirects() {
    return [
      {
        source: '/login',
        destination: '/auth/login',
        permanent: true,
      },
      {
        source: '/register',
        destination: '/auth/register',
        permanent: true,
      },
      {
        source: '/verify-email',
        destination: '/auth/verify',
        permanent: false,
      },
      {
        source: '/reset-password',
        destination: '/auth/reset-password',
        permanent: false,
      },
      {
        source: '/books/:slug((?!.*\\.pdf$).*)',
        destination: '/book/:slug',
        permanent: false,
      },
    ];
  },
};

export default nextConfig;
