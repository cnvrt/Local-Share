import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  serverExternalPackages: ['bonjour-service'],
  poweredByHeader: false,
  reactStrictMode: true,
  outputFileTracingExcludes: {
    '*': [
      './android/**',
      './ios/**',
      './native/**',
      './docs/**',
      './scripts/**',
      './public/LocalShare.apk',
    ],
  },
};

export default nextConfig;
