# Broadcast and presence

Read this page when many people see the same updates and few of them send any: presence, chat, a
live poll or counter, cursors, notifications, or a dashboard that only the server updates. It
covers sending to every socket, tags and attachments, updates from the Worker, "changed" hints,
and when one object isn't enough.

This page builds on the [rules for every design](../realtime.md#rules-for-every-design). When
people join by a code or a link, read [rooms.md](rooms.md) too.

## Send to every socket

One object holds every socket that watches the same thing, such as one poll, one chat channel, or
one dashboard, and sends each update to all of them. Guard each send:

```ts
/** Sends one message to every open socket, or to every open socket with `tag`. */
private broadcast(message: unknown, tag?: string) {
  const text = JSON.stringify(message);
  for (const ws of this.ctx.getWebSockets(tag)) {
    if (ws.readyState !== WebSocket.OPEN) continue;
    try {
      ws.send(text);
    } catch {
      // The socket closed after the check. The other sockets still get the message.
    }
  }
}
```

- `getWebSockets()` can return a socket after `close()` was called on it, as
  [`getWebSockets`](https://developers.cloudflare.com/durable-objects/api/state/#getwebsockets)
  describes, and `send()` throws a `TypeError` on a socket that sent its close, as
  [State and error behavior](https://developers.cloudflare.com/workers/runtime-apis/websockets/#state-and-error-behavior)
  describes. Without the guard, one closing socket ends the loop, and every socket after it misses
  the message.
- A `send()` that doesn't throw doesn't prove delivery. After a network failure, `send()` can
  discard a message without an error. When a client must not miss a state, use the sequence
  numbers and the resync from [actions.md](actions.md#sequence-numbers).
- Don't rely on the order of `getWebSockets()`. In this project's tests it differed from the order
  in which the object accepted the sockets. Sort by a field of the attachment when order matters.

## Tags and attachments

Two features tell sockets apart:

- **Tags** are strings that you pass to `acceptWebSocket(server, tags)`, at most 10 of up to 256
  characters each, as
  [`acceptWebSocket`](https://developers.cloudflare.com/durable-objects/api/state/#acceptwebsocket)
  describes. `getWebSockets(tag)` returns only the sockets with that tag. Use a tag for a group
  that's known at the upgrade, such as a role (`"host"`, `"spectator"`) or a channel, and pass it
  to `broadcast()`.
- **An attachment** is a value that you store on a socket with `serializeAttachment()`. It holds at
  most 16,384 bytes, survives hibernation, and is lost when the socket closes, as
  [`serializeAttachment`](https://developers.cloudflare.com/durable-objects/best-practices/websockets/#websocketserializeattachment)
  describes. Use it for what the object learns after the upgrade, such as who the socket is.

`deserializeAttachment()` returns `any`, and this project's lint refuses a type assertion from
`any`, so check the value's shape in a function that returns your type:

```ts
type Viewer = { id: string; name: string };

/** Reads a socket's attachment, or returns `null` when it isn't a viewer. */
function readViewer(ws: WebSocket): Viewer | null {
  const value: unknown = ws.deserializeAttachment();
  if (typeof value !== "object" || value === null) return null;
  if (!("id" in value) || typeof value.id !== "string") return null;
  if (!("name" in value) || typeof value.name !== "string") return null;
  return { id: value.id, name: value.name };
}
```

The check also covers a socket that stayed connected through a deploy. Its attachment has the
shape that the old code wrote.

## Presence

Presence is the list of who has a socket open. Build it from the sockets, and don't store it:

- Read the list from `getWebSockets()`, with only the open sockets, through `readViewer()`. A
  stored list costs rows written on every join and leave, and it goes stale when a restart drops
  sockets without telling the object, as [rooms.md](rooms.md#expiry) describes.
- Send the whole list to a socket when it joins, and a short join or leave message to the others
  after each change. When the list is long, send a count instead of the names.
- One person with two tabs has two sockets. Key the list by the person's ID in the attachment, so
  that the person appears once.
- A socket can die without a close. With the keepalive from [client.md](client.md#keepalive),
  `this.ctx.getWebSocketAutoResponseTimestamp(ws)` returns when the runtime last answered that
  socket's ping, as
  [`getWebSocketAutoResponseTimestamp`](https://developers.cloudflare.com/durable-objects/api/state/#getwebsocketautoresponsetimestamp)
  describes. Close a socket whose last ping is older than a few keepalive intervals.

## Chat, cursors, and other messages from clients

- A chat message is an action that doesn't conflict with others. Store each one as a row of a
  table, as [actions.md](actions.md#store-the-state-after-every-action) describes, delete the
  oldest rows past a limit, and send the latest rows to a socket when it joins.
- Relay without storing what's stale a second later, such as a cursor position or a "typing"
  flag, and send it to every socket but the sender's.
- Have the client send a cursor at most every 50 to 100 ms, the interval that
  [Batch messages](https://developers.cloudflare.com/durable-objects/best-practices/websockets/#batch-messages-to-reduce-overhead)
  suggests. Incoming messages are billed as requests at 20 to 1, as
  [Pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) describes, so ten
  people who each send 10 a second use the Free plan's 100,000 requests a day in about 5.5 hours.

## Updates that only the server makes

When an update comes from the server, such as from a cron trigger, a queue consumer, a webhook, or
a form post, the Worker calls an RPC method on the object, which stores the update and sends it:

```ts
// In the class
async publish(update: Score): Promise<void> {
  this.ctx.storage.kv.put("latest", update);
  this.broadcast({ type: "score", ...update });
}

// In a route, a queue consumer, or a scheduled() handler
await env.ROOM.getByName("match-42").publish({ home: 2, away: 1 });
```

- Send the stored update to each socket when it opens, so that a client that joins between
  updates doesn't wait for the next one.
- Await the call. An RPC call that nobody awaits loses its errors, as
  [Always await RPC calls](https://developers.cloudflare.com/durable-objects/best-practices/rules-of-durable-objects/#always-await-rpc-calls)
  describes. Each call is billed as one request.
- Check the sender before you call the object: a webhook's signature, or a form's `Origin` and
  identity, as for an upgrade.
- A Preview runs no Cron Triggers and consumes no queue messages, as
  [Preview resources](https://developers.cloudflare.com/workers/previews/resources/#cron-triggers)
  describes. Put the work in a function that a test or a route can call too.

## Send a "changed" hint, then read

When the state is large, differs for each viewer, or holds what only some viewers may see, don't
send it on the socket. Send a hint, such as `{ "type": "changed", "seq": 42 }`, and let each
client read the state from a route that calls an RPC method on the object.

- The socket then carries nothing private, so every viewer gets the same message, and the route
  checks each reader the way any route does.
- A lost hint costs one late update. The next hint, or a read when the socket opens, catches up.
- Each read is a request to the Worker and an RPC call, which is billed as a request. Without a
  limit, a busy object makes every client read on every change. Limit each client to one read at
  a time, and one more after it, however many hints arrived meanwhile:

```ts
/** Returns a function to call for each hint. It runs one read at a time, and one more after. */
export function coalesce(read: () => Promise<void>, gapMs = 1_000): () => void {
  let running = false;
  let again = false;
  const run = async (): Promise<void> => {
    running = true;
    again = false;
    try {
      await read();
    } catch {
      // The page keeps what it shows. The next hint reads again.
    }
    await new Promise((resolve) => setTimeout(resolve, gapMs));
    running = false;
    if (again) await run();
  };
  return () => {
    if (running) again = true;
    else void run();
  };
}
```

One object can send a hint to another, such as a match that tells its tournament that a turn
passed. The parent then reads the child's state by RPC. Have the parent also read its children on
its alarm. Without that, a hint that fails leaves the parent wrong until the next change.

## When one object isn't enough

One object runs one event at a time, with a soft limit of 1,000 requests a second, and an object
that gets more than it can queue answers with an overloaded error, as
[Limits](https://developers.cloudflare.com/durable-objects/platform/limits/#how-much-work-can-a-single-durable-object-do)
describes. One incoming message that goes to a thousand sockets is a thousand sends, so Cloudflare
says to load-test the broadcast at the expected number of sockets, as
[Message throughput](https://developers.cloudflare.com/durable-objects/best-practices/architecture-guidance/#message-throughput-limits)
describes.

- Start with one object for each thing that people watch. Separate polls or channels already
  spread the load, so split one object only when a test shows that it falls behind.
- When one object can't keep up, keep it as the source and add relay objects beneath it. The
  source sends each update to the relays, each relay holds a capped share of the sockets, and the
  Worker picks a relay for each new socket by hashing an ID, as
  [Broadcast capacity](https://developers.cloudflare.com/durable-objects/best-practices/architecture-guidance/#scale-fan-out-tree)
  describes.
- For an audience on several continents, use one object for each region, with the region in the
  name and a location hint, as
  [Use regional instances](https://developers.cloudflare.com/durable-objects/best-practices/architecture-guidance/#regional-instances)
  describes.
- Don't split one feed into an object for each field. A client can then need many sockets, so
  Cloudflare suggests that one object filter the updates for each client instead.

## Test a broadcast

With the [test helpers](../testing.md#test-durable-objects-and-websockets), test that a message
from one socket reaches the others, that a broadcast in the handler that closes a socket still
reaches the rest, and that an RPC call through `env.ROOM.getByName()` reaches an open socket.

## Read next

- [Use WebSockets](https://developers.cloudflare.com/durable-objects/best-practices/websockets/)
- [Durable Object State](https://developers.cloudflare.com/durable-objects/api/state/)
- [Architecture guidance](https://developers.cloudflare.com/durable-objects/best-practices/architecture-guidance/)
- [Pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/)
