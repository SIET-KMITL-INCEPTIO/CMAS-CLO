// Vercel project settings for the client (Root Directory = app/client).
//
// The refresh token is a SameSite=Strict cookie (app/server/src/lib/cookie.ts): a browser
// sends it only when the API is on the same site as the page. With the client on
// *.vercel.app and the API on another host, every reload would sign the user out. So
// Vercel serves the API under the page's own origin and the cookie stays as strict as it is.
//
// Set API_ORIGIN (https://host, no path) in the Vercel project. The server's CORS_ORIGIN
// must be this site's origin exactly: POST /auth/refresh compares the Origin header to it.

// eslint-disable-next-line no-undef -- Node file; the lint config assumes browser globals
const apiOrigin = (process.env.API_ORIGIN ?? "").replace(/\/+$/, "")

// Fail the build: a missing value would publish a site whose every request 404s.
if (!/^https:\/\/[^/?#]+$/.test(apiOrigin)) {
  throw new Error("Set API_ORIGIN to the API server's origin, e.g. https://api.example.com")
}

// Report-only until the real site has run without a violation (see Dockerfile.prod).
const contentSecurityPolicy = [
  "default-src 'self'",
  "script-src 'self' https://accounts.google.com/gsi/client",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://accounts.google.com/gsi/style",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data: blob:",
  "connect-src 'self' https://accounts.google.com/gsi/",
  "frame-src https://accounts.google.com/gsi/",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join("; ")

export const config = {
  framework: "vite",
  // "/" = call the API on this origin (src/lib/app.constants.ts).
  buildCommand: "VITE_API_URL=/ npm run build",
  outputDirectory: "dist",
  rewrites: [
    // First match wins: the API before the single-page-app fallback.
    { source: "/api/:path*", destination: `${apiOrigin}/api/:path*` },
    // Client-side routes: a reload or a shared link loads the app, not a 404.
    { source: "/(.*)", destination: "/index.html" },
  ],
  headers: [
    // The same set the nginx image sends (Dockerfile.prod).
    {
      source: "/(.*)",
      headers: [
        { key: "X-Frame-Options", value: "SAMEORIGIN" },
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "X-XSS-Protection", value: "0" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        { key: "Content-Security-Policy-Report-Only", value: contentSecurityPolicy },
      ],
    },
    // API answers carry student data: Vercel's edge must never cache one.
    {
      source: "/api/(.*)",
      headers: [{ key: "x-vercel-enable-rewrite-caching", value: "0" }],
    },
  ],
}
