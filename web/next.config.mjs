/** @type {import('next').NextConfig} */
const API = process.env.STUDIO_API_URL || "http://127.0.0.1:8000";

export default {
  // the ported AIMON 2.x screens call `${NEXT_PUBLIC_API_URL}/v2/...`: same-origin /api proxy, STUDIO session cookie
  env: { NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL || "/api" },
  // the browser talks to /api/* on the same origin, so the session cookie just works
  // 1.0 진도표 links in the 2.x screens (/student, /admin) lead to the STUDIO home, where 1.0 has no page
  async redirects() {
    return [{ source: "/student", destination: "/", permanent: false }, { source: "/admin", destination: "/", permanent: false }];
  },
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${API}/:path*` }];
  },
};
