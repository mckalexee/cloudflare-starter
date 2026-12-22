// Middleware that gives every response mutable headers. A response that a handler passes through
// from elsewhere, such as a `fetch()` result, a Durable Object's WebSocket upgrade, or
// `Response.redirect()`, has immutable headers in workerd. The middleware that sets security
// headers after `next()` would throw on it, and the request would fail with a 500.
import type { MiddlewareHandler } from "hono";

/**
 * Replaces the response with a copy whose headers can change. The copy keeps the status, the body
 * stream, and the `webSocket` of a `101` upgrade, so a socket passes through unchanged. Register it
 * after every middleware that sets headers after `next()`, so that it runs before them on the way
 * out.
 */
export const mutableResponse: MiddlewareHandler = async (c, next) => {
  await next();
  c.res = new Response(c.res.body, c.res);
};
