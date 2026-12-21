# Operations

Read this page before the first deploy of a class, and again before a deploy that adds, renames,
or removes one. It covers what a deploy does to live objects, class lifecycle and rollbacks,
Previews, rate limiting, logs, and cost.

This page builds on rules 7 and 8 of the
[rules for every design](../realtime.md#rules-for-every-design). [deploy.md](../deploy.md) covers
the workflows, secrets, Previews, rollbacks, and observability for the whole Worker.

## What a deploy does to live objects

By default, an object that's running keeps its old code until it hibernates, or for at most 300
seconds, and then resets and adopts the new code, as
[Code updates](https://developers.cloudflare.com/durable-objects/deployments/durable-objects-code-updates/)
describes. The rules say what that means for sockets. Beyond that:

- A secret change is a deploy too. `wrangler secret put` creates a new version and deploys it at
  once, as [Secrets](https://developers.cloudflare.com/workers/configuration/secrets/) describes.
- To change the wait for every class of the Worker, set `durable_objects.code_update_strategy` in
  `wrangler.jsonc`: `deferred` with a `max_delay` from 0 to 86,400 seconds, or `immediate`. For
  one deploy, such as a security fix that can't wait, add
  `--durable-objects-code-update-mode immediate` to `wrangler deploy`, which resets every running
  object at once.
- An object that never hibernates, such as one that runs a simulation, resets when `max_delay`
  passes at the latest, and can reset earlier.
  [fast-tick.md](fast-tick.md#what-survives-an-interruption) says what it keeps.
- The strategy doesn't delay restarts for Workers runtime updates, as
  [Limitations](https://developers.cloudflare.com/durable-objects/deployments/durable-objects-code-updates/#limitations)
  describes, so clients reconnect even when you haven't deployed. [client.md](client.md) covers
  the reconnect.

## Class lifecycle and rollbacks

Each deploy compares the `exports` entries with the classes that the code exports and with the
namespaces that exist, as
[Durable Object class exports](https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/)
describes. A class in the code with no entry gets no namespace, and a live entry for a class that
the code doesn't export fails the deploy.

- **To back a feature out,** keep the class exported and its entry in `exports`. Make the class
  refuse new sockets with a close code that tells clients to stop, and keep its `alarm()`, so
  that objects that already hold storage still expire.
- **To delete a class and the data of every object,** remove the class from the code and its
  binding, and change its entry to `"state": "deleted"`. There's no trash, and the deploy fails
  while another Worker binds to the class, as
  [Delete a Durable Object class](https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/#delete-a-durable-object-class)
  describes. Copy what you need first.
- **To rename a class,** use three deploys, as
  [Avoid downtime during a rename](https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/#avoid-downtime-during-a-rename)
  describes.
- Gradual deployments don't support `exports`, as
  [Constraints and limitations](https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/#constraints-and-limitations)
  describes, so each deploy goes to all traffic at once.

A rollback can't cross a lifecycle change, as
[Rollbacks](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/#bindings)
describes, and creating a class is one. The first version with a class is then the oldest that
you can roll back to. When the feature that uses a new class is risky, deploy the class in a
change of its own first, so that a rollback of the feature doesn't cross that line.

A rollback changes no storage. Objects keep what the newer code wrote, so the older code must read
it, as [actions.md](actions.md#change-the-stored-shape) describes. [deploy.md](../deploy.md#roll-back)
has the commands.

## Previews

[deploy.md](../deploy.md#d1-and-durable-objects) covers the namespace that each Preview gets, and
the binding under `previews`. Also:

- A Preview's objects keep their storage from one deploy of that Preview to the next, and lose
  it when the Preview is deleted, as
  [Preview resources](https://developers.cloudflare.com/workers/previews/resources/#durable-objects)
  describes. A push can meet storage that an earlier push wrote in an older shape, the same as
  production can.
- A Preview runs no Cron Triggers and consumes no queue messages, as
  [Preview resources](https://developers.cloudflare.com/workers/previews/resources/#cron-triggers)
  describes. Test that work through a test or a route.
- A rate limiting binding under `previews` needs a `namespace_id` of its own, as the next section
  shows.

## Rate limit before the object

Every upgrade that reaches an object wakes it and is billed as a request. After the Worker checks
the shape of the name, as the rules describe, limit how fast one browser can open sockets and
create rooms, with the Rate Limiting binding. Declare it as the
[binding checklist](../../AGENTS.md#add-a-binding-var-or-secret) describes:

```jsonc
"ratelimits": [
  { "name": "SOCKET_LIMITER", "namespace_id": "1001", "simple": { "limit": 30, "period": 60 } },
],
// In the `previews` block:
"ratelimits": [
  { "name": "SOCKET_LIMITER", "namespace_id": "1002", "simple": { "limit": 30, "period": 60 } },
],
```

In the route, before the call to the object, with `key` from the list that follows:

```ts
const { success } = await c.env.SOCKET_LIMITER.limit({ key });
if (!success) throw new HttpError(429, "Too many sockets. Try again in a minute.");
```

- `period` is 10 or 60 seconds. Counts are approximate and separate in each Cloudflare location,
  so the limit slows a flood and isn't an exact quota, as
  [Rate Limiting](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/#accuracy)
  describes.
- Two bindings with the same `namespace_id` share counters across the account, other Workers
  included. Without its own ID, every Preview spends production's budget.
- Cloudflare advises against a key from the IP address, which many people can share, as
  [Best practices](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/#best-practices)
  describes. A cookie alone is worse: a script sends a new value with each request and never
  reaches the limit. So use two limits. Key the one that stops a flood on the address, set high
  enough for an office that shares one. Key a tighter one on a browser ID, a random value in a
  cookie, only when the Worker signs the cookie and checks the signature, so that a client can't
  make up a new ID. Key an IPv6 address by its first four groups, its /64, after you expand `::`,
  because one device can use many addresses in its /64.
- In tests, the local binding counts exactly: with a limit of 3, the fourth upgrade with one key
  got 429. A suite that sends every request with one key runs out, so give each test its own key,
  such as its own cookie.

## Logs

- The request log writes one line for each upgrade, with status 101. Its duration is the
  handshake, not the life of the socket. To see how long sockets live, log a line from the object
  when a socket closes, with its close code and an ID.
- Don't log each message. On the Free plan, an account can ingest at most 0.5 GB of logs and other
  observability data a day, as
  [Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/#limits)
  describes. Log refusals and closes.
- `pnpm tail` holds the logs of an upgraded request until its socket closes, and Cloudflare says
  not to connect it to a Worker with heavy traffic, as
  [Development tools](https://developers.cloudflare.com/durable-objects/platform/known-issues/#development-tools)
  describes. Starting it needs a software update that can replace a running object, as
  [Global uniqueness](https://developers.cloudflare.com/durable-objects/platform/known-issues/#global-uniqueness)
  describes, so its clients reconnect.

## Cost

[fast-tick.md](fast-tick.md#what-a-tick-costs) works through the cost of duration. This table
lists what else is billed, from
[Pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/):

| What happens                                    | Billed as                           |
| ----------------------------------------------- | ----------------------------------- |
| An upgrade, an RPC method call, or an alarm run | One request                         |
| An incoming message                             | One request for every 20 messages   |
| An outgoing message                             | Nothing                             |
| A `put()`, a delete, or a `setAlarm()`          | Rows written                        |
| Time while the object runs or can't hibernate   | Duration, at 128 MB                 |
| Stored data                                     | Storage, until your code deletes it |

- The Free plan includes, each day, 100,000 requests, 13,000 GB-s, 100,000 rows written, and 5
  million rows read, and 5 GB of storage in total. Past any one of them, operations on your
  objects can fail with an error until the limits reset at 00:00 UTC.
- The Paid plan includes, each month, 1 million requests, then $0.15 a million, and 50 million
  rows written, then $1.00 a million, and 5 GB-month of storage, then $0.20 a GB-month. Usage
  past an included amount is rounded up to the next unit.
- A spending limit doesn't stop messages on open sockets, as the rules describe. While it blocks
  objects, it holds their alarms, and it deletes a held alarm that was scheduled more than seven
  days earlier, as
  [Alarm recovery](https://developers.cloudflare.com/durable-objects/platform/spend-management/#alarm-recovery)
  describes. An object whose expiry alarm was deleted keeps its storage, so when a socket or a call
  reaches an object that has storage and `getAlarm()` returns `null`, set the alarm again.

## Before the first deploy

1. The class is exported from `src/worker.ts` and declared in `exports`, and a test reaches it
   through the Worker.
2. Under `previews`, every `env` binding of the class and every rate limiting binding is declared
   again, the rate limiting ones with their own `namespace_id`.
3. The Worker checks each upgrade and rate limits it before the object, and the object caps its
   sockets and messages, as the rules describe.
4. Every temporary object that writes storage sets an alarm that deletes it, and no request can
   create an object that's meant to stay.
5. The client reconnects and stops on your "don't come back" codes, as [client.md](client.md)
   describes.

## Read next

- [Durable Objects code updates](https://developers.cloudflare.com/durable-objects/deployments/durable-objects-code-updates/)
- [Durable Object class exports](https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/)
- [Rate Limiting](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/)
- [Limits](https://developers.cloudflare.com/durable-objects/platform/limits/) and
  [Pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/)
