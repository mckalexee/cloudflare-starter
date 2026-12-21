// Tests for the middleware that gives every response mutable headers. Each test that sends a
// request uses a small Hono app with `secureHeaders()`, which sets headers after `next()` and
// throws on a response whose headers are immutable.
import { Hono } from "hono";
import { secureHeaders } from "hono/secure-headers";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createApp } from "#http/index.ts";
import { mutableResponse } from "#http/mutable-response.ts";

// `Response.redirect()` returns immutable headers in workerd, the same as a response that a route
// passes through from a Durable Object or a `fetch()`.
function createTestApp(options: { mutable: boolean }) {
  const app = new Hono().use(secureHeaders());
  if (options.mutable) app.use(mutableResponse);
  return app
    .get("/moved", () => Response.redirect("http://example.com/new", 302))
    .get("/socket", () => {
      const { 0: client, 1: server } = new WebSocketPair();
      server.accept();
      server.addEventListener("message", (event) => {
        server.send(event.data);
      });
      return new Response(null, { status: 101, webSocket: client });
    });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("mutableResponse", () => {
  it("lets the security headers reach a response with immutable headers", async () => {
    const response = await createTestApp({ mutable: true }).request("/moved");

    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe("http://example.com/new");
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(response.headers.get("X-Frame-Options")).toBe("SAMEORIGIN");
  });

  it("is what keeps that response from failing with a 500", async () => {
    // Hono's default error handler logs the error to the console.
    vi.spyOn(console, "error").mockImplementation(() => {});

    const response = await createTestApp({ mutable: false }).request("/moved");

    expect(response.status).toBe(500);
  });

  it("keeps the WebSocket of a 101 upgrade, and a frame echoes", async () => {
    const response = await createTestApp({ mutable: true }).request("/socket", {
      headers: { Upgrade: "websocket" },
    });

    expect(response.status).toBe(101);
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    const socket = response.webSocket;
    if (socket === null) throw new Error("Expected the 101 response to carry a WebSocket.");
    socket.accept();
    const echo = new Promise((resolve) => {
      socket.addEventListener("message", (event) => resolve(event.data));
    });
    socket.send("hello");
    expect(await echo).toBe("hello");
    socket.close(1000, "The test finished.");
  });

  it("is the last middleware before the first route in createApp()", () => {
    const { routes } = createApp();
    // `app.use()` without a path registers a middleware as `ALL /*`. Every route after the
    // middleware has its own method or path, and the catch-all, if there is one, comes after them.
    const firstRoute = routes.findIndex((route) => route.method !== "ALL" || route.path !== "/*");

    expect(firstRoute).toBeGreaterThan(0);
    expect(routes[firstRoute - 1]?.handler).toBe(mutableResponse);
  });
});
