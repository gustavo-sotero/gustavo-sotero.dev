import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { NextConfig } from 'next';
import { env } from './src/lib/env';

const workspaceRoot = join(dirname(fileURLToPath(import.meta.url)), '../..');

function getS3RemotePattern() {
  const parsed = new URL(env.NEXT_PUBLIC_S3_PUBLIC_DOMAIN);
  const basePath = parsed.pathname.replace(/\/$/, '');

  return {
    protocol: parsed.protocol.replace(':', '') as 'http' | 'https',
    hostname: parsed.hostname,
    ...(parsed.port ? { port: parsed.port } : {}),
    pathname: `${basePath || ''}/**`,
  };
}

const s3RemotePattern = getS3RemotePattern();

const nextConfig: NextConfig = {
  reactCompiler: true,
  output: 'standalone',
  cacheComponents: true,
  // The Next image optimizer loads `sharp` at runtime. Its native binary is
  // resolved dynamically (per platform), so file tracing misses it and
  // `/_next/image` fails inside the standalone output.
  outputFileTracingIncludes: {
    '/**': ['./node_modules/sharp/**', './node_modules/@img/**'],
  },
  turbopack: {
    root: workspaceRoot,
  },
  // Prevent @react-pdf/renderer from being bundled on the server.
  // It is client-only and loaded via dynamic({ ssr: false }) at runtime.
  serverExternalPackages: ['@react-pdf/renderer'],
  images: {
    remotePatterns: [
      s3RemotePattern,
      // Allow localhost only in development (never in production builds)
      ...(process.env.NODE_ENV !== 'production'
        ? [{ protocol: 'http' as const, hostname: 'localhost' }]
        : []),
    ],
  },
};

export default nextConfig;
