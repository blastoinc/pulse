function loopback(url: URL) {
  return /^https?:$/.test(url.protocol) &&
    /^(?:localhost|(?:[a-z0-9-]+\.)+localhost|127\.0\.0\.1|\[::1\])$/i.test(url.hostname);
}

export function local(req: Request, env: { BLASTO_LOCAL_MODE?: string }) {
  return env.BLASTO_LOCAL_MODE === "true" && loopback(new URL(req.url));
}

/** The origin that browsers use. A proxy may terminate HTTPS before the Node server. */
export function publicOrigin(req: Request) {
  const url = new URL(req.url);
  return loopback(url) ? url.origin : url.origin.replace(/^http:/, "https:");
}

export function cors(req: Request, env: { BLASTO_LOCAL_MODE?: string }) {
  const origin = req.headers.get("Origin");
  if (!origin || !local(req, env)) return;
  try {
    const url = new URL(origin);
    if (origin === url.origin && loopback(url)) return {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Credentials": "true",
      "Access-Control-Allow-Headers": "Authorization, Content-Type, X-Pulse-User, X-API-Version",
      "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    };
  } catch { /* opaque origin */ }
}
