/** @type {import('next').NextConfig} */
const API = process.env.STUDIO_API_URL || "http://127.0.0.1:8000";

export default {
  // the ported AIMON 2.x screens call `${NEXT_PUBLIC_API_URL}/v2/...`: same-origin /api proxy, STUDIO session cookie
  env: { NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL || "/api" },
  // the browser talks to /api/* on the same origin, so the session cookie just works
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${API}/:path*` }];
  },
};
