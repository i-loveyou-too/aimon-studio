/** @type {import('next').NextConfig} */
const API = process.env.STUDIO_API_URL || "http://127.0.0.1:8000";

export default {
  // the browser talks to /api/* on the same origin, so the session cookie just works
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${API}/:path*` }];
  },
};
