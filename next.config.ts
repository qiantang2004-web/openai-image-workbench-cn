import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
    // Stop `next dev` from writing AGENTS.md / CLAUDE.md into the repo root.
    agentRules: false,
    devIndicators: false,
    // Credentials and generated originals are runtime data, never server build inputs.
    outputFileTracingExcludes: {
        '/*': ['./.env*', './.local/**/*', './generated-images/**/*']
    },
    ...(process.env.OPENAPI_STANDALONE === '1' && { output: 'standalone' })
};

export default nextConfig;
