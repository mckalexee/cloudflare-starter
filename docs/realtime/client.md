# The browser client

Read this page when the project has pages that open a socket. It covers the browser side:
reconnecting with backoff, a keepalive, hidden tabs, close codes, protocol versions, and what the
browser bundle may import. The code uses the plain `WebSocket` API, so it fits any framework.

This page builds on the [rules for every design](../realtime.md#rules-for-every-design), which say
why a token goes in the first message and never in the URL.

## A client that reconnects

A socket drops on a network change, on a deploy, and when Cloudflare updates the Workers runtime.
Cloudflare says to design clients that reconnect and restore the application's state, as
[Connection lifetime](https://developers.cloudflare.com/workers/runtime-apis/websockets/#connection-lifetime)
describes. This function keeps one socket open to a path on the page's own host. Use it as a
starting point, and connect it to your pages' state:

```ts
const PING = '{"type":"ping"}';
const PONG = '{"type":"pong"}';
// Codes that mean "don't come back": another tab took the seat, room gone, version too old.
const STOP_CODES = new Set([4003, 4004, 4006]);
const MAX_ATTEMPTS = 8;

/** Returns the wait before reconnect attempt `attempt`, counted from 1. */
export function reconnectDelay(attempt: number, random = Math.random): number {
  const base = Math.min(10_000, 250 * 2 ** (attempt - 1));
  return Math.round(base / 2 + (random() * base) / 2);
}

function socketUrl(path: string): string {
  const url = new URL(path, location.href);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.href;
}

/** Keeps a socket open to `path`, and calls `onStop` when it gives up or gets a stop code. */
export function liveSocket(
  path: string,
  hello: () => unknown,
  onMessage: (data: string) => void,
  onStop: (code: number) => void,
): () => void {
  let current: WebSocket | null = null;
  let attempt = 0;
  let retry: ReturnType<typeof setTimeout> | undefined;

  const open = () => {
    const ws = new WebSocket(socketUrl(path));
    current = ws;
    let ping: ReturnType<typeof setInterval> | undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let healthy: ReturnType<typeof setTimeout> | undefined;

    // Runs on the socket's close event, or when its keepalive deadline passes.
    const drop = (code: number) => {
      clearInterval(ping);
      clearTimeout(deadline);
      clearTimeout(healthy);
      if (current !== ws) return;
      current = null;
      attempt += 1;
      if (STOP_CODES.has(code) || attempt > MAX_ATTEMPTS) onStop(code);
      else retry = setTimeout(open, reconnectDelay(attempt));
    };

    ws.addEventListener("open", () => {
      ws.send(JSON.stringify(hello()));
      healthy = setTimeout(() => (attempt = 0), 5_000);
      ping = setInterval(() => {
        ws.send(PING);
        deadline ??= setTimeout(() => {
          drop(1006);
          ws.close();
        }, 10_000);
      }, 20_000);
    });
    ws.addEventListener("message", (event) => {
      clearTimeout(deadline);
      deadline = undefined;
      if (current === ws && typeof event.data === "string" && event.data !== PONG) {
        onMessage(event.data);
      }
    });
    ws.addEventListener("close", (event) => drop(event.code));
  };

  open();
  return () => {
    clearTimeout(retry);
    const ws = current;
    current = null;
    ws?.close(1000);
  };
}
```

- `hello()` returns the first message, with the token if the client holds one. On every new
  socket, the object then sends the whole state, as
  [actions.md](actions.md#resync-after-a-reconnect) describes.
- If you add a way to replace a socket, such as a "reconnect now" button, ignore every event from
  a socket that isn't `current`, including `open`. In one project, a replaced socket that opened
  late sent its token and took the seat back from the socket that replaced it.

## Backoff and jitter

Each wait starts near 250 ms and doubles up to 10 seconds, and is a random time between half and
all of that. When a deploy restarts an object, every one of its clients drops at the same moment.
Without the random part, they all reconnect at the same moments and wake the object together on
every retry.

- Reset the count only after a socket stays open for 5 seconds. A socket that the object closes
  right after it opens, for a reason that has no stop code, otherwise retries every 250 ms forever.
- Stop after a few attempts, show the person what happened, and offer a button that starts again.
  Start again on the browser's `online` event too. In one project, a client retried code 1006
  forever, with no cap.

## Keepalive

A socket can die without a close event, and the client then waits for messages that never come. A
ping with a deadline for its answer finds such a socket. The browser's `WebSocket` can't send a
protocol ping, so the client sends a ping message, and the runtime answers it without waking the
object:

```ts
// In the class
constructor(ctx: DurableObjectState, env: Env) {
  super(ctx, env);
  ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG));
}
```

- The runtime answers a message that matches `PING` with `PONG`, as
  [`setWebSocketAutoResponse`](https://developers.cloudflare.com/durable-objects/api/state/#setwebsocketautoresponse)
  describes, and Cloudflare's
  [hibernation example](https://developers.cloudflare.com/durable-objects/examples/websocket-hibernation-server/)
  sets the pair in the constructor too. Each string is at most 2,048 characters. Send the exact
  string. The answer costs no duration, as
  [Pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) describes.
- The client compares each message with `PONG` before it parses anything, because the pong isn't
  one of your protocol's messages. Any message counts as an answer to a ping.
- [broadcast.md](broadcast.md#presence) uses the same pings to find sockets that died.

## A hidden tab

- Keep the keepalive running while the tab is hidden, so that a person who comes back finds a
  live socket or a reconnect in progress, not a page that shows an old state. A browser can slow
  timers in a hidden tab, so send a ping at once on `visibilitychange` when the tab becomes
  visible.
- A hidden tab runs no `requestAnimationFrame` callbacks. Time an action against the object's
  answer and a timer, not against animation frames. A timeout that counts them never fires in a
  hidden tab.

## Close codes

| Code                                          | What it means                                                                | What the client does                            |
| --------------------------------------------- | ---------------------------------------------------------------------------- | ----------------------------------------------- |
| 1000 or 1005, after the page called `close()` | The close that the page started finished                                     | Nothing                                         |
| 1006                                          | No close message arrived: a network failure, a restart, or a refused upgrade | Reconnect with backoff                          |
| A code in your "don't come back" list         | The object ended the session, such as when another tab took the seat         | Stop, and show the reason from the last message |
| Any other, your other 4000 codes included     | The socket dropped                                                           | Reconnect with backoff                          |

A client that closes with 1000 sees 1005 when the object replies with a bare `ws.close()`, as the
[rules](../realtime.md#rules-for-every-design) require. Code 1005 means that the close carried no
code, as the [WebSocket protocol](https://www.rfc-editor.org/rfc/rfc6455#section-7.1.5) defines,
so decide by whether the page started the close, not by the code.

## Protocol versions

A page runs the code that it loaded, across deploys and rollbacks, as
[Older pages and rollbacks](https://developers.cloudflare.com/workers/versions-and-deployments/version-skew/#older-pages-and-rollbacks)
describes.

- Put a version number in every message, such as `"v": 2`. Both sides ignore fields that they
  don't know, so a new field needs no new version.
- Raise the version only for a change that old code can't handle. The object sends a message that
  asks the page to reload, then closes the socket with a stop code, such as 4006. Without the stop
  code, an old page reconnects forever to an object that refuses it.
- Send a new message type only after the other side shows that it knows the type, such as with a
  field in the object's first message. An object that still runs the old code refuses a type that
  it doesn't know.

## Keep server code out of the browser bundle

Put the message types and their parsers in a directory that both the browser and the Worker
import, and give it the import rule from
[fast-tick.md](fast-tick.md#share-the-simulation-with-the-browser). From a module that loads a
validation library or a Workers-only module, the browser imports only types, with `import type`,
which leaves nothing in the output. A plain import puts the library in the browser bundle, or
breaks the build on a Workers-only module.

<!-- @starter:web -->

In this template, pages live in `src/web/`. Call `liveSocket()` in an effect, and call the function
that it returns in the effect's cleanup. The default client entry of React Router wraps the app
in `StrictMode`, which in development runs each effect, its cleanup, and the effect again, so the
first socket opens and closes at once. That spends an upgrade against any rate limit.

<!-- @starter:end -->

## Test the client

Vitest runs in workerd, where there's no page and no `location`, so test the pure parts there:
`reconnectDelay()` with a fixed `random`, and your message parsers. To test the whole client, run
it in a browser with a tool such as Playwright, which this project doesn't set up.

## Read next

- [WebSockets](https://developers.cloudflare.com/workers/runtime-apis/websockets/), for close
  codes and socket states
- [Use WebSockets](https://developers.cloudflare.com/durable-objects/best-practices/websockets/)
- [Version skew and static assets](https://developers.cloudflare.com/workers/versions-and-deployments/version-skew/)
