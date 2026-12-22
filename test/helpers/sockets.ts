// A WebSocket client for tests. It opens a socket through any function that answers a `Request`,
// the Worker entry by default, so a test can drive a socket route in workerd without a network. It
// queues the frames that arrive, so a test reads them in order with `next()`.
import { exports } from "cloudflare:workers";
import { afterEach } from "vitest";

/** Any function that answers a `Request`, such as a Hono app's `fetch` or the Worker entry. */
export type SocketFetch = (request: Request) => Promise<Response>;

/** The code and reason of a close frame. */
export type SocketClose = { code: number; reason: string };

// Every socket that `openSocket()` opened and that hasn't closed yet, so `useSockets()` can close
// what a test leaves open.
const live = new Set<WebSocket>();

/**
 * Sends a WebSocket upgrade request to `url` and accepts the socket from the `101` response. It
 * throws when the response isn't an upgrade. The result holds the raw `socket` and three methods:
 * `send()` sends a string or an `ArrayBuffer` as it is and any other value as JSON, `next()` waits
 * for the next frame and parses a JSON text frame, and `closed()` resolves with the close frame's
 * code and reason. `next()` rejects when no frame arrives within the timeout, 2 seconds by
 * default.
 */
export async function openSocket(
  url: string,
  fetcher: SocketFetch = (request) => exports.default.fetch(request),
) {
  const response = await fetcher(new Request(url, { headers: { Upgrade: "websocket" } }));
  const socket = response.webSocket;
  if (response.status !== 101 || socket === null) {
    throw new Error(`Expected a WebSocket upgrade, got HTTP ${response.status}.`);
  }
  socket.accept();
  live.add(socket);

  // A frame goes to the oldest waiting `next()` call, or into the queue when none is waiting.
  const frames: unknown[] = [];
  const waiters: ((frame: unknown) => void)[] = [];
  socket.addEventListener("message", (event) => {
    const frame = parseFrame(event.data);
    const waiter = waiters.shift();
    if (waiter === undefined) frames.push(frame);
    else waiter(frame);
  });
  const closed = new Promise<SocketClose>((resolve) => {
    socket.addEventListener("close", (event) => {
      live.delete(socket);
      resolve({ code: event.code, reason: event.reason });
    });
  });

  return {
    socket,
    send(value: unknown) {
      socket.send(
        typeof value === "string" || value instanceof ArrayBuffer ? value : JSON.stringify(value),
      );
    },
    next(timeoutMs = 2_000): Promise<unknown> {
      if (frames.length > 0) return Promise.resolve(frames.shift());
      return new Promise((resolve, reject) => {
        // A waiter that timed out leaves the list, so the next frame goes to a later call.
        const timer = setTimeout(() => {
          waiters.splice(waiters.indexOf(waiter), 1);
          reject(new Error(`No WebSocket frame arrived within ${timeoutMs} ms.`));
        }, timeoutMs);
        const waiter = (frame: unknown) => {
          clearTimeout(timer);
          resolve(frame);
        };
        waiters.push(waiter);
      });
    },
    closed: () => closed,
  };
}

/**
 * Closes every socket that a test left open, after each test in the file. Call it at the top of
 * any test file that opens sockets, so that an open socket can't keep a server busy for the next
 * test.
 */
export function useSockets() {
  afterEach(() => {
    for (const socket of live) {
      if (socket.readyState === WebSocket.OPEN) socket.close(1000, "The test finished.");
    }
    live.clear();
  });
}

// A text frame that holds JSON becomes the parsed value. Any other frame stays as it arrived.
function parseFrame(data: unknown): unknown {
  if (typeof data !== "string") return data;
  try {
    return JSON.parse(data) as unknown;
  } catch {
    return data;
  }
}
