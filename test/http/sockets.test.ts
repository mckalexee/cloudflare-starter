// Tests for the WebSocket test helper. They run it against a small Hono app that echoes each frame
// through a plain `WebSocketPair`, so the helper is tested without a Durable Object.
import { Hono } from "hono";
import { describe, expect, it } from "vitest";

import { openSocket, type SocketClose, useSockets } from "../helpers/sockets.ts";

useSockets();

// The close frame that the server received on each socket, in the order the sockets opened.
const serverCloses: Promise<SocketClose>[] = [];

function createTestApp() {
  return new Hono()
    .get("/echo", (c) => {
      if (c.req.header("Upgrade") !== "websocket") return c.text("Expected a WebSocket.", 426);
      const { 0: client, 1: server } = new WebSocketPair();
      server.accept();
      server.addEventListener("message", (event) => {
        if (event.data === "close") server.close(4000, "Asked to close.");
        else server.send(event.data);
      });
      serverCloses.push(
        new Promise((resolve) => {
          server.addEventListener("close", (event) => {
            resolve({ code: event.code, reason: event.reason });
          });
        }),
      );
      return new Response(null, { status: 101, webSocket: client });
    })
    .get("/plain", (c) => c.text("Not a socket."));
}

const app = createTestApp();
const fetcher = (request: Request) => Promise.resolve(app.fetch(request));

describe("openSocket", () => {
  it("sends a value as JSON and parses the JSON frame that comes back", async () => {
    const socket = await openSocket("http://example.com/echo", fetcher);

    socket.send({ type: "ping", count: 1 });

    expect(await socket.next()).toEqual({ type: "ping", count: 1 });
  });

  it("returns a text frame that isn't JSON as the string", async () => {
    const socket = await openSocket("http://example.com/echo", fetcher);

    socket.send("hello");
    socket.send("there");

    expect(await socket.next()).toBe("hello");
    expect(await socket.next()).toBe("there");
  });

  it("rejects next() when no frame arrives in time, and keeps a later frame", async () => {
    const socket = await openSocket("http://example.com/echo", fetcher);

    await expect(socket.next(50)).rejects.toThrow("No WebSocket frame arrived within 50 ms.");

    socket.send("late");
    expect(await socket.next()).toBe("late");
  });

  it("resolves closed() with the server's close code and reason", async () => {
    const socket = await openSocket("http://example.com/echo", fetcher);

    socket.send("close");

    expect(await socket.closed()).toEqual({ code: 4000, reason: "Asked to close." });
  });

  it("rejects a response that isn't an upgrade", async () => {
    await expect(openSocket("http://example.com/plain", fetcher)).rejects.toThrow(
      "Expected a WebSocket upgrade, got HTTP 200.",
    );
  });
});

// The second test checks what the hook did after the first one, so the two run in this order.
describe("useSockets", () => {
  let leftOpen: Promise<SocketClose> | undefined;

  it("leaves a socket open at the end of a test", async () => {
    const socket = await openSocket("http://example.com/echo", fetcher);
    socket.send("still here");
    expect(await socket.next()).toBe("still here");
    leftOpen = serverCloses.at(-1);
  });

  it("closed that socket after the test", async () => {
    // Without the hook, the server never sees a close, so the race ends with the timeout instead.
    const timeout = new Promise((resolve) => setTimeout(() => resolve("still open"), 2_000));

    expect(await Promise.race([leftOpen, timeout])).toEqual({
      code: 1000,
      reason: "The test finished.",
    });
  });
});
