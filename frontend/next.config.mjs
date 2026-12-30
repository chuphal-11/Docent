import { readFileSync } from "node:fs";

const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));

/**
 * Browser requests go to same-origin `/api/*`, which Next proxies to the FastAPI
 * backend. API_BASE_URL is a server-side variable read when the server builds
 * and starts (rewrites are resolved at build time and baked into the routes
 * manifest, so set it before `next build`).
 */
const API_BASE_URL = (process.env.API_BASE_URL || "http://localhost:8000").replace(/\/$/, "");

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  output: "standalone",
  poweredByHeader: false,
  env: { NEXT_PUBLIC_APP_VERSION: pkg.version },
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${API_BASE_URL}/:path*` }];
  },
};

export default nextConfig;
