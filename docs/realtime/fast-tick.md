# Fast tick

Read this page when an object runs a simulation on a clock, many times a second, such as an arena
game at 30 Hz, a racing game, or a shared physics toy. It covers the timer, what a tick costs,
input and snapshots, code that the browser and the Worker share, and interruptions.

This page builds on the [rules for every design](../realtime.md#rules-for-every-design). A
simulation usually runs in a room, so read [rooms.md](rooms.md) for seats and expiry.

## Run the timer only while something runs

The object runs the simulation with `setInterval`. A pending interval keeps the object from
hibernating, so the object is billed for duration for every second that the timer exists, as
[Lifecycle](https://developers.cloudflare.com/durable-objects/concepts/durable-object-lifecycle/)
describes. Start the timer when a round starts, and clear it when the round ends, when it pauses,
and when nobody is connected:

```ts
/** Starts the loop. A second call while it runs does nothing. */
private start() {
  this.loop ??= setInterval(() => this.advance(), TICK_MS);
}

/** Stops the loop and stores the paused state, so the object can hibernate. */
private pause() {
  clearInterval(this.loop);
  this.loop = undefined;
  this.ctx.storage.kv.put("paused", { tick: this.tick });
}

override webSocketClose(ws: WebSocket) {
  ws.close();
  const open = this.ctx.getWebSockets().filter((other) => other.readyState === WebSocket.OPEN);
  if (open.length === 0 && this.loop !== undefined) this.pause();
}
```

- `getWebSockets()` can still return the socket that's closing, so count only open sockets.
- Pause when nobody has sent input for a while, too, such as for a minute. Without it, a round
  that two people walked away from runs, and bills, until the room expires.
- Pause when a player's socket drops, and resume when the player is back within the reconnect
  window from [rooms.md](rooms.md#expiry).

## What a tick costs

Work out the cost before you choose a tick rate. These figures come from
[Pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) and
[Limits](https://developers.cloudflare.com/durable-objects/platform/limits/). Read both pages
again before you rely on them.

**Duration.** An object is billed for 128 MB while it runs, so one second of a running timer
costs 0.128 GB-s.

- The Free plan includes 13,000 GB-s a day, which is about 101,500 seconds, or 28 hours, of one
  running simulation. A 3-minute round costs 23.04 GB-s, so the day covers about 560 rounds.
- The Paid plan includes 400,000 GB-s a month, then charges $12.50 for each million GB-s, with
  usage rounded up to the next million. One simulation that runs for a whole 30-day month costs
  331,776 GB-s, inside the included amount. Ten of them cost 3,317,760 GB-s, which is 2,917,760
  over, billed as 3 million, or $37.50.

**Incoming messages.** Incoming messages are billed as requests at 20 to 1, and outgoing ones
are free. The Free plan includes 100,000 requests a day. Two players who each send input 30 times
a second send 10,800 messages in a 3-minute round, billed as 540 requests, so the day covers
about 180 rounds. That's fewer than the duration allows, so input, not the timer, sets the limit.
Send input only when it changes, and put more than one tick of input in one message.

**Rows written.** Each `put()` counts as rows written, and the Free plan includes 100,000 a day.
A simulation that stores its state on every tick at 30 Hz uses that in under an hour. Keep the
running state in memory, and store it only when the simulation pauses or ends.

**CPU.** By default, an object gets 30 seconds of CPU time, which each incoming request or
message resets. An object that uses more than 30 seconds of CPU between incoming requests has a
greater chance of being evicted and reset, as the
[Limits](https://developers.cloudflare.com/durable-objects/platform/limits/) footnotes describe.
Ticks from the timer aren't incoming requests, so a simulation that runs while nobody sends
anything uses up that budget. The idle pause protects against this as well.

## Count ticks, not time

The simulation's clock is the tick count. Every timer inside a round, such as a cooldown or a
countdown, counts ticks. A round then depends only on its inputs and its seed, so a test can
replay it exactly. The system clock can't do that, and in a deployed Worker, `Date.now()`
advances only after I/O, as
[Performance and timers](https://developers.cloudflare.com/workers/runtime-apis/performance/)
describes.

## Input and snapshots

The browser sends input, and the object sends snapshots. Positions, hits, and scores never come
from a browser.

- **Input** says what the player pressed, for one tick or a few, with a sequence number. The
  object queues a few inputs for each player and drops the oldest past that, so a burst after a
  network stall can't pile up. It checks each value's range, and the simulation caps speeds, so a
  crafted input gains nothing.
- **A snapshot** carries the tick, the last input sequence number that the object applied for
  that player, the state, and the events since the last snapshot. The browser replays its inputs
  that came after that number on top of the snapshot, so its own movement doesn't wait for the
  round trip.

Outgoing messages are free, so snapshots cost the player's data rather than your bill. In one
project, full snapshots at 30 Hz measured 2 to 6.8 KB each, which is up to about 37 MB for each
player in a 3-minute round, a lot for a phone on mobile data. Send fewer snapshots and let the
browser draw between them, send only what changed, and round numbers before you send them. For
high-frequency state, Cloudflare suggests batching every 50 to 100 ms, as
[Batch messages](https://developers.cloudflare.com/durable-objects/best-practices/websockets/#batch-messages-to-reduce-overhead)
describes.

## Share the simulation with the browser

Put the simulation in its own directory, such as `src/sim/`, as pure code: a function from a
state and the inputs to the next state, with a random source that takes a seed. The object
imports it to run the round, the browser imports it to predict its own player, and tests import
it to run a round tick by tick with no socket. With the same seed and inputs, a test gets the
same result on every run, and the browser's prediction stays close to what the object computes.

The directory must import nothing from the rest of `src/` or from the Workers runtime, or the
browser bundle breaks or grows. Keep it flat, and add an override to `.oxlintrc.json` that
enforces it:

```jsonc
{
  // The simulation runs in the browser and in the Worker, so it imports only its own files.
  "files": ["src/sim/**"],
  "rules": {
    "no-restricted-imports": [
      "error",
      {
        "patterns": [
          {
            "regex": "^(#|\\.\\./|cloudflare:|node:)",
            "message": "src/sim runs in the browser and the Worker. Import only its own files.",
          },
        ],
      },
    ],
  },
}
```

[client.md](client.md) covers the rest of what keeps server-only code out of the browser.

## What survives an interruption

A deploy, a runtime update, or an eviction can restart the object in the middle of a round, and
a restart closes its sockets, as
[Shutdown behavior](https://developers.cloudflare.com/durable-objects/concepts/durable-object-lifecycle/#shutdown-behavior)
describes. The running state is in memory, so it's lost, on purpose.

- Store that a round is running, once, when it starts. When the object wakes to find a running
  round in storage and no simulation in memory, it tells the clients that the round was
  interrupted, and returns the room to where a new round can start.
- Don't store snapshots to resume from. A stored copy is always behind, so a resumed round jumps
  back in time for every player, and some rounds would resume from a state that no player saw.
- A paused round is in storage, so it survives a restart and resumes when the players are back.

## Test a simulation

- Test the simulation as pure code, tick by tick, with a fixed seed.
- In object tests, shorten the tick and seed the random source through a setting that only tests
  change, and never wait on real deadlines.
- Pause the loop before `evictDurableObject()`. In a test here, it didn't return while an
  interval was pending.

[Test Durable Objects and WebSockets](../testing.md#test-durable-objects-and-websockets) has the
helpers.

## Read next

- [Pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/)
- [Limits](https://developers.cloudflare.com/durable-objects/platform/limits/)
- [Use WebSockets](https://developers.cloudflare.com/durable-objects/best-practices/websockets/)
- [Lifecycle of a Durable Object](https://developers.cloudflare.com/durable-objects/concepts/durable-object-lifecycle/)
