# Actions

Read this page when shared state changes one action at a time: a move in a turn-based game, a
vote, a quiz answer, a stroke on a whiteboard, or an edit to a document. It covers storage after
each action, sequence numbers, repeated actions, conflicts, resync, and timers on the alarm.

This page builds on the [rules for every design](../realtime.md#rules-for-every-design). For the
room around the actions, read [rooms.md](rooms.md).

## The object decides

A client sends what the person wants to do, never the state that results. The object checks each
message before it changes anything, in this order: its size, its shape, the phase of the room,
and whether the sender may act. A client is any program that can open a socket, not only your
pages, so a check that only the browser makes is no check.

- Measure a message before you parse it, so that an oversized message costs no parsing.
- Check each field's type and range. JSON text such as `1e999` parses to `Infinity`, which a
  check for "is a number" passes.
- Answer a refused action on the sender's socket alone, with a reason, and change nothing.

## Store the state after every action

Write the new state before you send it to anyone. Between actions the object usually hibernates,
which is what makes a slow game or an idle poll cheap, and hibernation discards memory. See
[Lifecycle](https://developers.cloudflare.com/durable-objects/concepts/durable-object-lifecycle/).

The synchronous key-value API fits state that's one value, such as a board or a tally:

```ts
/** Applies one move from `seat`, or returns why it refused the move. */
private async move(seat: number, afterSeq: number, cell: number): Promise<string | null> {
  const state = this.ctx.storage.kv.get<Shared>("state");
  if (state === undefined) return "no-room";
  if (afterSeq !== state.seq) return "stale";
  if (state.turn !== seat) return "not-your-turn";
  if (state.board[cell] !== null) return "taken";
  state.board[cell] = seat;
  state.seq += 1;
  state.turn = 1 - seat;
  state.turnDeadline = { seq: state.seq, at: Date.now() + TURN_MS };
  this.ctx.storage.kv.put("state", state);
  await this.armAlarm(state);
  this.send({ type: "state", seq: state.seq, turn: state.turn, board: state.board });
  return null;
}
```

- Writes with no `await` between them are stored together, or not at all, as
  [`transaction()`](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/#transaction)
  describes. Keep the state and its sequence number in one value, or write them with no `await`
  between.
- Each `put()` counts as rows written, and each `setAlarm()` counts as one, as
  [Pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/#sqlite-storage-backend)
  describes. The Free plan includes 100,000 rows written a day. A move in the example writes at
  least two rows, because each move starts a new turn timer. For an expiry that only moves later,
  such as "a week after the last action", store the time of the last action instead, and let the
  alarm set itself again when it finds that the expiry moved.
- State that grows with each action, such as a whiteboard's strokes or a document's history,
  belongs in a table with one row for each item. One value that holds them all is read and
  rewritten whole for each action, and a key and value together, or one table row, is at most
  8 MB, as [Limits](https://developers.cloudflare.com/durable-objects/platform/limits/)
  describes.
- `armAlarm()` is in [Timers on the alarm](#timers-on-the-alarm). `send()` sends to every socket,
  and [broadcast.md](broadcast.md) shows how to do that safely when a socket is closing.

## Sequence numbers

Give the shared state a sequence number that each accepted action increases by one. Every state
message carries it.

- **For actions that exclude each other,** such as turns, or two people moving one card, the
  client sends the number its view is based on, and the object refuses an action that's behind.
  Without it, an action applies to a state that the person never saw.
- **For actions that don't conflict,** such as votes, answers, or strokes, accept them whatever
  their number, and make a repeat harmless instead. Store one vote for each seat, so that a vote
  sent twice replaces itself, or give each action an ID that the client chooses and the object
  remembers.
- The client ignores a state message whose number isn't greater than the one it holds, because a
  reconnect can deliver an old one after a new one.
- Order events with the counter, not with `Date.now()`. In a deployed Worker, the clock advances
  only after I/O, so two events in one handler read the same time, as
  [Performance and timers](https://developers.cloudflare.com/workers/runtime-apis/performance/)
  describes.

## Two people change the same thing

The object runs one event at a time, and the storage calls in the example are synchronous, so
one move finishes before the next message starts. That holds only while the handler awaits
nothing but storage. When it awaits a `fetch()` or a call to another object, another message can
run in between, as
[Avoid race conditions with non-storage I/O](https://developers.cloudflare.com/durable-objects/best-practices/rules-of-durable-objects/#avoid-race-conditions-with-non-storage-io)
describes. Read the state again after the `await`, or check that the sequence number didn't
change.

Then choose, for each kind of change, what happens when two arrive close together:

- **First wins:** the sequence number check refuses the second, and its sender gets the current
  state. Use it for turns and for anything that only one person can take.
- **Last wins:** the second replaces the first. Use it for a value where the latest choice is
  the one that counts, such as a title or a setting.
- **Both apply:** use it when the changes touch different items, such as two strokes on a
  whiteboard. Two people who type in one paragraph need a merge algorithm, which is beyond this
  page.

## Resync after a reconnect

When a socket takes its seat again, the object sends the whole state and its sequence number. The
client replaces what it holds. The object can't know which messages a client missed, and one
state message is simpler than a replay.

- When the whole state is too large for one message to be practical, such as a long document,
  load it with an HTTP request to a route that calls an RPC method, then apply only the state
  messages with a greater number.
- A client that gets no answer to an action within a few seconds undoes what it showed and
  reconnects. Without it, a socket that died without a close leaves the person acting into
  nothing. [client.md](client.md) covers the keepalive that finds such a socket.

## Timers on the alarm

A turn timer, a question timer, or a voting deadline belongs on the object's alarm, not on
`setTimeout`. A pending `setTimeout` keeps the object from hibernating, so it's billed for the
whole wait, and a restart loses it. An alarm wakes the object at the time you stored.

Store each deadline with the state, and point the one alarm at the earliest. When it runs,
handle what's due and set the alarm for the next one, as
[Scheduling multiple events with a single alarm](https://developers.cloudflare.com/durable-objects/api/alarms/#scheduling-multiple-events-with-a-single-alarm)
describes:

```ts
override async alarm() {
  const state = this.ctx.storage.kv.get<Shared>("state");
  if (state === undefined) return;
  const now = Date.now();
  if (state.emptyAt !== null && state.emptyAt <= now) {
    await this.ctx.storage.deleteAll();
    return;
  }
  const deadline = state.turnDeadline;
  if (deadline !== null && deadline.at <= now) {
    // A late or repeated alarm can find that the turn it was set for already ended.
    const current = deadline.seq === state.seq;
    if (current) {
      state.seq += 1;
      state.turn = 1 - state.turn;
    }
    state.turnDeadline = current ? { seq: state.seq, at: now + TURN_MS } : null;
    this.ctx.storage.kv.put("state", state);
    if (current) {
      this.send({ type: "state", seq: state.seq, turn: state.turn, board: state.board });
    }
  }
  await this.armAlarm(state);
}

/** Points the one alarm at the earliest stored deadline. */
private async armAlarm(state: Shared) {
  const times = [state.emptyAt, state.turnDeadline?.at].filter(
    (at): at is number => typeof at === "number",
  );
  if (times.length > 0) await this.ctx.storage.setAlarm(Math.min(...times));
}
```

- Tie each deadline to what it was set for, here the sequence number of the turn, and drop a
  deadline that's due and no longer current. An alarm runs at least once and can run again, so
  without the check a late or repeated alarm ends a turn that already moved on.
- A timeout is an action like any other. It increases the sequence number, so a move that the
  late player sent at the same moment is refused as stale.
- Send a deadline to clients as the milliseconds left, not as a time of day. A browser's clock
  can differ from Cloudflare's, and the client counts down from its own clock.
- Test an alarm with `runDurableObjectAlarm()`. Fake timers don't fire alarms.

## Change the stored shape

An object keeps its state across deploys, so new code finds state in the shape that old code
wrote. Put a version number in the stored state, and convert an old shape when you read it. Add
fields rather than rename them, so that a rollback to older code still reads what newer code
wrote. [operations.md](operations.md) covers deploys and rollbacks.

## Read next

- [Rules of Durable Objects](https://developers.cloudflare.com/durable-objects/best-practices/rules-of-durable-objects/),
  for input gates and race conditions
- [SQLite-backed Durable Object Storage](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/)
- [Alarms](https://developers.cloudflare.com/durable-objects/api/alarms/)
- [Pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/)
