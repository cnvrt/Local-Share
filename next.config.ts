import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  ...(process.env.BUILD_DESKTOP === '1' ? { output: 'standalone' } : {}),
  serverExternalPackages: ['bonjour-service'],
  poweredByHeader: false,
  reactStrictMode: true,
};

export default nextConfig;
