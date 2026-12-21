# Rooms

Read this page when people join a shared thing by a code or a link, such as a match, a quiz, a
document, or a whiteboard. It covers names, creation, seats, a second tab, spectators, expiry, and
more than one class.

This page builds on the [rules for every design](../realtime.md#rules-for-every-design), and its
examples extend the `Room` class from
[Add a class to this project](../realtime.md#add-a-class-to-this-project).

## One object for each shared thing

Make each room one object, and use the room's code as its name. The object holds what the room's
clients share and decides every change to it. Cloudflare calls this the
[atom of coordination](https://developers.cloudflare.com/durable-objects/best-practices/rules-of-durable-objects/#model-your-durable-objects-around-your-atom-of-coordination).

- Don't put every room in one object. All the site's traffic would then go through one thread,
  as [Do not use a single Durable Object as a global singleton](https://developers.cloudflare.com/durable-objects/best-practices/rules-of-durable-objects/#do-not-use-a-single-durable-object-as-a-global-singleton)
  describes.
- An object starts near the first request that reaches it, and it doesn't move afterward, as
  [Data location](https://developers.cloudflare.com/durable-objects/reference/data-location/#provide-a-location-hint)
  describes. Create a room from the request of the person who starts it.

## Names and codes

A code that people read aloud or type needs an alphabet without characters that look alike. Six
characters from the 32 in `23456789ABCDEFGHJKLMNPQRSTUVWXYZ` give about a billion codes, and 32
divides 256, so each random byte maps to a character with no bias. Convert what the person typed
to uppercase before the Worker checks the shape of the name.

Anyone can try codes. When a guessed code must not let a stranger in, such as for a private
document, use a long random name in the link instead, and limit how fast one client can try
names, as [operations.md](operations.md) describes.

## Create a room without leaking storage

Make creation its own step, so that a socket can join only a room that exists. A create route
calls an [RPC method](https://developers.cloudflare.com/durable-objects/best-practices/create-durable-object-stubs-and-send-requests/)
on the object, which Cloudflare recommends over `fetch()` for everything but the upgrade.

```ts
// In the Room class
async create(): Promise<boolean> {
  if (this.ctx.storage.kv.get("state") !== undefined) return false;
  this.ctx.storage.kv.put("state", newState(Date.now() + EMPTY_ROOM_MS));
  await this.ctx.storage.setAlarm(Date.now() + EMPTY_ROOM_MS);
  return true;
}

// In the route module
async function createRoom(env: Env, triesLeft = 5): Promise<string> {
  const code = newCode();
  if (await env.ROOM.getByName(code).create()) return code;
  if (triesLeft <= 1) throw new HttpError(503, "Couldn't create a room. Try again.");
  return createRoom(env, triesLeft - 1);
}
```

- `create()` returns `false` when the code is taken, and the Worker tries another. With about a
  billion codes, a collision is rare while rooms are few, and five tries make a failure unlikely.
- `create()` sets the alarm that ends the room when nobody joins. Without it, a room that someone
  created and never used keeps its storage.
- Check `Origin` on the create route, the same as on the upgrade, so that another site can't
  create rooms from a visitor's browser.

An upgrade for a code that was never created must write nothing. The object accepts the socket,
says why it refuses, and closes it:

```ts
override fetch(): Response {
  const { 0: client, 1: server } = new WebSocketPair();
  this.ctx.acceptWebSocket(server);
  if (this.ctx.storage.kv.get("state") === undefined) {
    server.send(JSON.stringify({ type: "closed", reason: "no-room" }));
    server.close(CLOSE_ROOM_GONE, "No such room");
  }
  return new Response(null, { status: 101, webSocket: client });
}
```

A browser can't read the status of a refused upgrade. It sees close code 1006, the same as for a
network failure, so without the message and the close code the client keeps retrying a room
that will never accept it. Use codes from 4000 to 4999, which the [WebSocket protocol](https://www.rfc-editor.org/rfc/rfc6455#section-7.4.2)
leaves to applications, and a reason of at most 123 bytes, as
[`close()`](https://developers.cloudflare.com/workers/runtime-apis/websockets/#close) describes.
[client.md](client.md) covers what the client does with each code.

## Seats

A seat is a place in the room that one person holds, such as a player, the host, or an editor.
Without accounts, a seat token proves who holds a seat:

1. A new socket's first message asks for a seat, and carries the token that the client holds, if
   any.
2. For a new seat, the object makes a token of 128 random bits with `crypto.getRandomValues()`
   and sends it only to that socket.
3. The object stores only the token's SHA-256 hash, and compares hashes with
   [`timingSafeEqual()`](https://developers.cloudflare.com/workers/runtime-apis/web-crypto/#timingsafeequal),
   which doesn't leak through its timing how much of a hash matched.

```ts
async function sha256(text: string): Promise<ArrayBuffer> {
  return crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
}

export async function newSeatToken(): Promise<{ token: string; hash: ArrayBuffer }> {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const token = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return { token, hash: await sha256(token) };
}

export async function tokenMatches(token: string, hash: ArrayBuffer): Promise<boolean> {
  const subtle = crypto.subtle;
  if (!hasTimingSafeEqual(subtle)) throw new Error("timingSafeEqual is unavailable.");
  return subtle.timingSafeEqual(await sha256(token), hash);
}

// The DOM library in `tsconfig.json` types `crypto.subtle` without the Workers-only
// `timingSafeEqual()`, so this guard proves that the method exists without a cast.
function hasTimingSafeEqual(
  subtle: SubtleCrypto,
): subtle is SubtleCrypto & { timingSafeEqual(a: ArrayBuffer, b: ArrayBuffer): boolean } {
  return "timingSafeEqual" in subtle;
}
```

- Store the hash, not the token, so that whatever reads the room's storage can't take a seat.
- Keep the hashes in the room's own storage, so that a token works only in its own room. In one
  project, a token for one room was accepted on another room's socket.
- Once a socket holds a seat, record the seat in the socket's attachment, and find a seat's
  socket by reading attachments. Tags are given to `acceptWebSocket()`, before the first message
  says who the socket is. `deserializeAttachment()` returns `any`, and the lint refuses a cast,
  so check the value's shape in a function that returns your type.
- The browser keeps the token in `sessionStorage` when each tab is its own person, or in
  `localStorage` when every tab of the browser is the same person.

<!-- @starter:web -->

On a private site, the Worker passes on who's signed in, as the rules describe. When a person
should keep a seat in every tab and on every device, bind the seat to that identity instead.

<!-- @starter:end -->

Give a socket that hasn't asked for a seat a few seconds to do so, and cap how many such sockets
the room holds at once. Without both, idle sockets fill the room's socket cap and block a person
who reconnects. Record when each socket opened in its attachment, and close late ones when the
next upgrade arrives and when the alarm runs. A `setTimeout` for each socket would keep the
object from hibernating, and it's lost when the object restarts.

## A second tab

When a socket brings the token of a seat that another socket holds, close the old socket with a
close code of your own, such as 4003, and seat the new one. The old tab treats that code as "don't
reconnect". Without this, two tabs that hold one token take the seat from each other in a loop.

## Spectators

A spectator socket holds no seat and sends nothing.

- Open it on its own path, and tag it in `acceptWebSocket(server, ["spectator"])`, so that
  `getWebSockets("spectator")` finds every spectator. See
  [`acceptWebSocket`](https://developers.cloudflare.com/durable-objects/api/state/#acceptwebsocket).
- Close a spectator socket that sends a message. A keepalive that `setWebSocketAutoResponse`
  answers never reaches the object, so it doesn't count.
- Cap spectators apart from seats, so that people who watch never block a player who comes back.
  One object accepts at most 32,768 sockets, and CPU and memory can set a lower practical limit.
- Watching doesn't keep a room alive. A spectator never moves the room's expiry.
- When many people watch, read [broadcast.md](broadcast.md) for sending to every socket.

## Expiry

A room needs more than one deadline: one for a room that nobody joined, set in `create()`, and
one for a room whose people all left, set when the last seated socket closes and cleared when
someone returns. Store each deadline with the room's state, and point the one alarm at the
earliest. [actions.md](actions.md#timers-on-the-alarm) shows such an alarm.

- A restart can drop sockets without telling the object. In one project, seats looked connected
  after a restart until something checked. Have the alarm compare the seats with
  `getWebSockets()`, and start the leave deadline for a seat with no open socket.
- When the room ends, send each socket a message, close it with your "room gone" code, and then
  call `deleteAll()`.

## More than one class

Some projects need an object that isn't a room: a lobby that lists open rooms, matchmaking that
pairs people, or a tournament that seats its matches in rooms.

- Make each one a class of its own, added the same way as the first. Use one object for each
  lobby or tournament, not one for the whole site.
- Objects call each other by RPC on a stub, the same as the Worker does. Cloudflare's
  [parent-child pattern](https://developers.cloudflare.com/durable-objects/best-practices/rules-of-durable-objects/#use-parent-child-relationships-for-related-entities)
  has a parent that tracks its children, and children that keep their own state.
- Each RPC method call on a stub is billed as one
  [request](https://developers.cloudflare.com/durable-objects/platform/pricing/#compute-billing).
  When pages watch a parent whose children change often, read [broadcast.md](broadcast.md) for a
  "changed" hint that keeps the reads down.

## Test a room

With the helpers from
[Test Durable Objects and WebSockets](../testing.md#test-durable-objects-and-websockets), test
that an upgrade for an unknown code gets the message and the close code and leaves no keys in
`storage.kv.list()` and no alarm, that a second tab takes the seat and closes the first, and that
a token from one room doesn't seat a socket in another.

## Read next

- [Rules of Durable Objects](https://developers.cloudflare.com/durable-objects/best-practices/rules-of-durable-objects/)
- [Durable Object State](https://developers.cloudflare.com/durable-objects/api/state/), for
  sockets, tags, and auto-responses
- [Data location](https://developers.cloudflare.com/durable-objects/reference/data-location/)
