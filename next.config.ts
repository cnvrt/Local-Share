import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  serverExternalPackages: ['bonjour-service'],
  poweredByHeader: false,
  reactStrictMode: true,
};

export default nextConfig;
