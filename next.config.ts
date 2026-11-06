import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Stop `next dev` from writing AGENTS.md / CLAUDE.md into the repo root.
  agentRules: false,
  devIndicators: false,
  ...(process.env.OPENAPI_STANDALONE === '1' && { output: 'standalone' }),
};

export default nextConfig;
