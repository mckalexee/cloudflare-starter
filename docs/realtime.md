# Live updates and multiplayer

Read this page before you plan a feature in which more than one person sees a change without
reloading, or in which one thing coordinates many people at once: live votes, scores, chat,
presence, rooms, or a multiplayer game. Then read only the pages that your pattern needs.

This page and the pages in [realtime/](realtime/) use these terms:

- **Class:** a Durable Object class that the Worker exports.
- **Object:** one instance of a class. One **name** reaches one object, everywhere in the world.
- **Socket:** one WebSocket between a client and an object.
- **Client:** the browser tab or other program at the other end of a socket.
- **Message:** one WebSocket message, in either direction.
- **Upgrade:** the HTTP request that opens a socket.

Cloudflare changes limits and APIs. Before you rely on one, read the linked Cloudflare page and the
installed types in `worker-configuration.d.ts`.

## Decide whether you need a socket

Pick the first option that does the job:

1. **Refetch or poll.** When a change can wait a few seconds, the page fetches again on an
   interval or after an action. It needs nothing new.
2. **Server-Sent Events.** When only the server sends updates, a Worker answers with a
   `ReadableStream` and the `text/event-stream` content type, as
   [HTTP and Server-Sent Events](https://developers.cloudflare.com/agents/runtime/routing/http-sse/)
   shows.
3. **A WebSocket to a Durable Object.** When clients send changes and share one state, each shared
   thing, such as a room, a match, or a document, is one object. The object accepts the sockets,
   holds the state, and sends each change to every client.
4. **Another Cloudflare product.** For audio and video, read
   [Cloudflare Realtime](https://developers.cloudflare.com/realtime/). For an AI agent that keeps
   state, read [Agents](https://developers.cloudflare.com/agents/).

## Rules for every design

Each rule prevents a bill, a bug, or a security hole that earlier projects hit. The pattern pages
build on these rules and don't repeat them.

1. **Accept sockets with the Hibernation API, and always reply in `webSocketClose`.** Accept with
   `this.ctx.acceptWebSocket(server)`, never `server.accept()`. An object hibernates only when it
   has no socket accepted with `accept()`, no pending `setTimeout` or `setInterval`, no unfinished
   I/O, and no event in progress, after 10 seconds idle. An object that can hibernate isn't billed
   for duration, as [Lifecycle](https://developers.cloudflare.com/durable-objects/concepts/durable-object-lifecycle/)
   and [Pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) describe. In
   `webSocketClose`, call a bare `ws.close()`. Without it, in a test at this project's
   compatibility date, the client waited about 10 seconds and then saw code 1006. Don't pass on
   the code that you received without a check: `ws.close(code, reason)` throws for the codes that
   can't be sent, which are 1004, 1005, 1006, and 1015.
2. **Decide what must survive a restart, and keep it in storage or in a socket attachment.**
   Memory is lost when the object hibernates, when a deploy gives it new code, and when it's
   evicted. A socket's attachment (`ws.serializeAttachment()`) holds at most 16,384 bytes, as
   [WebSockets](https://developers.cloudflare.com/durable-objects/best-practices/websockets/)
   describes. A simulation that ticks keeps its running state in memory on purpose, and
   [fast-tick.md](realtime/fast-tick.md) says what it saves instead.
3. **Check the upgrade in the Worker, before it reaches the object.** Check the method, the
   `Upgrade` header, the `Origin` header, and the shape of the name. A browser lets a page on any
   site open a socket to yours, so `Origin` is how you tell your own pages apart. Every name that
   reaches an object wakes it, so a name that can't exist never gets that far.

<!-- @starter:web -->

On a private site, the upgrade check also includes the identity, from `requireIdentity()`. When
the object needs to know who's on a socket, the Worker sets that identity on the request that it
passes on, and overwrites any value that the client sent under the same name.

<!-- @starter:end -->

4. **Send a token in the first message after the socket opens.** Never put one in the URL or in
   `Sec-WebSocket-Protocol`. [Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/)
   store the request URL with its query string, and the request headers. Redaction goes by header
   name, so a token in `Sec-WebSocket-Protocol` is stored in plain text.
5. **Cap messages and sockets in the object.** In `webSocketMessage`, cap the size and the rate of
   messages, and close a socket that goes over. Before `acceptWebSocket`, cap the sockets on one
   object. A received message can be up to 32 MiB, incoming messages are billed as requests at 20
   to 1, and one object handles about 1,000 requests a second, as
   [Limits](https://developers.cloudflare.com/durable-objects/platform/limits/) describes. A
   spending limit doesn't block messages on a socket that's already open, as
   [Spend management](https://developers.cloudflare.com/durable-objects/platform/spend-management/)
   describes, so your caps are what stop a flood.
6. **Write nothing until a real action, and expire every temporary object with its one alarm.**
   The constructor runs on every wake. In one project, a `CREATE TABLE` in the constructor stored
   data for every name that anyone looked up, so create tables and rows when someone first does
   something. Storage stays until your code deletes it. For an object that people create and
   leave, such as a room or a match, set an alarm that ends it, and call
   `this.ctx.storage.deleteAll()` in `alarm()`. An object that holds what the project keeps, such
   as one scoreboard under a fixed name, sets no such alarm, so make sure that a request can't
   create more of them. An object has one alarm, and `setAlarm` replaces it. Delivery is at least
   once, so `alarm()` must be safe to run twice, as
   [Alarms](https://developers.cloudflare.com/durable-objects/api/alarms/) describes. From
   compatibility date 2026-02-24, `deleteAll()` also deletes the alarm, as the
   [SQLite storage API](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/)
   describes.
7. **Treat a deploy as a disconnect that clients recover from.** By default, an object adopts new
   code when it next hibernates, or after 300 seconds. Hibernation API sockets stay connected when
   the object updates after it hibernates, but a forced update disconnects them. A new Worker
   version can reach an object that still runs the old code, so keep messages compatible across
   one version. See [Code updates](https://developers.cloudflare.com/durable-objects/deployments/durable-objects-code-updates/).
8. **Declare classes with `exports`, and never remove one to back a feature out.** The
   `migrations` array is legacy, and a Worker can't use both. After a deploy with `exports`, later
   deploys can't return to `migrations`. Removing an entry while the class's namespace exists
   fails the deploy, and only a `"state": "deleted"` entry removes a class, which deletes its data
   for good. See
   [Durable Object class exports](https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/).
   [operations.md](realtime/operations.md) covers deploys, rollbacks, and Previews.

## Add a class to this project

The [binding checklist](../AGENTS.md#add-a-binding-var-or-secret) covers bindings in general.
These steps add what's specific to a Durable Object class:

1. Put the class in its own directory under `src/`, such as `src/rooms/room.ts`:

   ```ts
   import { DurableObject } from "cloudflare:workers";

   export class Room extends DurableObject<Env> {
     override fetch(): Response {
       const { 0: client, 1: server } = new WebSocketPair();
       this.ctx.acceptWebSocket(server);
       return new Response(null, { status: 101, webSocket: client });
     }

     override webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
       ws.send(message);
     }

     override webSocketClose(ws: WebSocket) {
       ws.close();
     }

     override async alarm() {
       await this.ctx.storage.deleteAll();
     }
   }
   ```

2. Export it from `src/worker.ts` with `export { Room } from "#rooms/room.ts";`. A class that
   `src/worker.ts` doesn't export still passes typegen, the type check, and the deploy dry run.
   Only a test that reaches the object fails, so write one.
3. Declare the class at the top level of `wrangler.jsonc`. Storage is SQLite:

   ```jsonc
   "exports": { "Room": { "type": "durable-object", "storage": "sqlite" } },
   ```

   Don't repeat `exports` under `previews`. Wrangler rejects it there with a warning.

4. Choose how the Worker reaches the class:
   - **`ctx.exports`:** read `c.executionCtx.exports.Room` in a route. Hono types `exports` as
     `any`, so give the value its type when you read it:
     `const rooms: DurableObjectNamespace<Room> = c.executionCtx.exports.Room;`. It needs no
     binding, and each Preview still gets its own namespace, so Cloudflare recommends it, as
     [Preview resources](https://developers.cloudflare.com/workers/previews/resources/#durable-objects)
     describes.
   - **An `env` binding:** declare it at the top level and again under `previews`, and call
     `c.env.ROOM`. Nothing warns when the Preview binding is missing, and the Preview can then
     fail with error 1101.

     ```jsonc
     "durable_objects": { "bindings": [{ "name": "ROOM", "class_name": "Room" }] },
     ```

5. Run `pnpm typegen`.
6. Add a route to a router in `src/http/routes/`, and mount it in `src/http/index.ts`. Return the
   object's response as it is. The app's middleware copies every response before it sets headers,
   so a `101` passes through with its socket:

   ```ts
   import { Hono } from "hono";

   import { HttpError } from "#lib/errors.ts";

   const ROOM_NAME = /^[a-z0-9-]{1,40}$/;

   export const roomRoutes = new Hono<{ Bindings: Env }>().get("/rooms/:name/socket", (c) => {
     if (c.req.header("Upgrade")?.toLowerCase() !== "websocket") {
       throw new HttpError(426, "Expected a WebSocket upgrade.");
     }
     if (c.req.header("Origin") !== new URL(c.req.url).origin) {
       throw new HttpError(403, "This origin can't open a socket.");
     }
     const name = c.req.param("name");
     if (!ROOM_NAME.test(name)) throw new HttpError(404, "No such room.");
     return c.env.ROOM.getByName(name).fetch(c.req.raw);
   });
   ```

   With `ctx.exports`, the last line calls `getByName(name)` on the typed value from step 4.

7. Add tests, as [Test Durable Objects and WebSockets](testing.md#test-durable-objects-and-websockets)
   describes.

## Find your pattern

Read the page for each row that fits, starting with [rooms.md](realtime/rooms.md) when it fits.

| What the project does                                      | Examples                                                                                  | Read                                  |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------- |
| People join a shared thing by a code or a link             | A match, a room, a document, a quiz                                                       | [rooms.md](realtime/rooms.md)         |
| State changes one action at a time                         | Turns, votes, answers, strokes, edits, and timers for a turn or a question                | [actions.md](realtime/actions.md)     |
| A simulation runs on a clock, many times a second          | An arena or a racing game at 30 Hz                                                        | [fast-tick.md](realtime/fast-tick.md) |
| Many people see the same updates, and few of them send any | Presence, chat, live counters, cursors, notifications, updates that only the server makes | [broadcast.md](realtime/broadcast.md) |

These projects show how the rows combine:

| Project                                  | Pages                                                           |
| ---------------------------------------- | --------------------------------------------------------------- |
| A card game with room codes              | Rooms, actions                                                  |
| An arena game at 30 Hz                   | Rooms, fast-tick                                                |
| A live poll                              | Broadcast, or no socket when a poll every few seconds is enough |
| A chat room                              | Broadcast                                                       |
| A quiz with a host and 200 players       | Rooms, actions, broadcast                                       |
| A shared whiteboard                      | Rooms, actions                                                  |
| A dashboard that only the server updates | Broadcast, or Server-Sent Events                                |

Two pages apply to every pattern:

- [client.md](realtime/client.md): read it when the project has pages. It covers the browser side
  of a socket: reconnecting, keepalives, hidden tabs, and close codes.
- [operations.md](realtime/operations.md): read it before the first deploy of a class. It covers
  deploys, class lifecycle, rollbacks, Previews, rate limiting, logs, and cost.
