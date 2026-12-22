# Testing

Tests run inside workerd, the runtime that serves the deployed Worker, through
`@cloudflare/vitest-plugin`. They use the bindings from `wrangler.jsonc`, the real Worker entry,
and real KV storage, and they never reach the network.

## Run the tests

```sh
pnpm test                             # every test once
pnpm test test/http/healthz.test.ts   # one file
pnpm test -t "returns the message"    # tests whose name matches
pnpm test:watch                       # rerun on change
pnpm test:coverage                    # coverage report in coverage/
pnpm test --no-isolate                # every file in one shared runtime
```

Each test file runs in its own isolated runtime by default. `--no-isolate` runs them all in one,
so state that one file leaves behind, such as a KV key or a changed var, can reach the next. Run
it before you merge a change to shared helpers or to anything with module-level state. When it
fails and the normal run passes, a test depends on the order the files run in.

## Configuration

`vitest.config.ts` sets up the runtime:

- `cloudflareTest({ wrangler: { configPath: "./wrangler.jsonc" } })` loads the Worker's bindings
  and compatibility settings from the same file that production uses.
- `miniflare.bindings` sets every var to its value in `wrangler.jsonc` and every secret in
  `secrets.required` to its value in `TEST_SECRETS`, or to an empty string. The plugin reads
  `.dev.vars`, `.env`, and the process environment over `wrangler.jsonc`, so these bindings keep
  your local values out of the tests. Give a new secret a value in `TEST_SECRETS` unless the tests
  expect it to be unset.

<!-- @starter:oauth -->

- `miniflare.bindings` also sets `MCP_RESOURCE` to `http://localhost:5173/mcp`, the origin that
  tests send requests to.

<!-- @starter:end -->

<!-- @starter:web -->

- `reactRouter()` in `plugins` resolves `virtual:react-router/server-build`, so requests reach the
  real Worker entry and the real web app.
- `environments.ssr.resolve.conditions` puts back the Workers resolve conditions (`workerd`,
  `worker`, `module`, `browser`). The React Router plugin sets its own conditions for the `ssr`
  environment, which drops them, and without them packages such as `@msw/cloudflare` load their
  Node entry instead of their Workers entry. The values match the Cloudflare Vite plugin's
  production build.

<!-- @starter:end -->

<!-- @starter:d1 -->

- `miniflare.bindings` also sets `TEST_MIGRATIONS` to the D1 migrations, and `setupFiles` runs
  `test/helpers/d1.ts` before each test file. [Test D1](#test-d1) explains both.

<!-- @starter:end -->

- `testTimeout` is 15 seconds instead of vitest's 5. The first request in a test file loads the
  Worker and its dependencies, which can take longer than five seconds on a busy machine.
- `coverage` uses istanbul over `src/**`. Istanbul instruments the code before it runs, so it
  works inside workerd, where V8 coverage isn't available.

## Call the Worker

Import `exports` from `cloudflare:workers` and call `exports.default.fetch()` to send a request
through the real entry and every layer that it composes.

```ts
import { exports } from "cloudflare:workers";

const response = await exports.default.fetch("http://example.com/healthz");
```

<!-- @starter:oauth -->

`workerFetch(path, init)` from `test/helpers/oauth.ts` does the same with paths relative to
`http://localhost:5173`, and returns redirects without following them, so a test can read
`Location`.

<!-- @starter:end -->

<!-- @starter:access -->

The vitest plugin doesn't populate `ctx.access`. To test the `ctx.access` branch of
`resolveIdentity()`, call it directly with a context object that has an `access` property, as
`test/http/access.test.ts` does. Requests with a `Cf-Access-Jwt-Assertion` header test the JWT
branch.

<!-- @starter:end -->

## Change vars in a test

`env` from `cloudflare:workers` is the same object that the Worker reads, so assigning to it
changes what the Worker sees. Restore every change after the test, or a later test sees it. For
a one-off change, save the value and restore it in `finally`.

<!-- @starter:access -->

`useAccessVars()` from `test/helpers/access.ts` returns a setter for `ACCESS_TEAM_DOMAIN` and
`ACCESS_AUD`, and restores them after each test.

<!-- @starter:end -->

<!-- @starter:web -->

`useWebAccess()` from the same file does the same for `WEB_ACCESS`.

<!-- @starter:end -->

<!-- @starter:oauth -->

`useAuthVars(initial)` from `test/helpers/oauth.ts` sets `ALLOWED_GITHUB_LOGINS` to `initial`
before each test, `*` by default, returns a setter, and restores the value after each test.

<!-- @starter:end -->

To pass different bindings to one call only, spread `env` into a new object, such as
`{ ...env, APP_NAME: "Test" }`, and pass it to code that takes `env` as an argument. The Hono
app's `fetch(request, env, ctx)` takes it, and its routes read the object as `c.env`.

<!-- @starter:mcp -->

The bearer token check in `src/auth/bearer.ts` also reads the `env` that you pass. MCP tools
don't. The MCP handler gives each tool the module-level `env` from `cloudflare:workers`, whatever
`env` you pass to the handler, so such a test still runs the tool with the default values. To
change a binding that a tool reads, assign to `env` from `cloudflare:workers` and restore it after
the test, as the start of this section describes.

<!-- @starter:end -->

## Mock outbound requests

Call `useNetwork()` from `test/helpers/network.ts` at the top of any test file whose code makes
outbound requests. It enables MSW through `@msw/cloudflare` for the file and returns the network
object:

- A catch-all handler answers every request that no test handler matches with a network error,
  so no test reaches the real network, and a missing mock fails fast in the code under test.
- `network.use(...handlers)` adds handlers for one test. They're removed after each test.
- If a test replaces the catch-all with `network.resetHandlers(handler)`, a request that no
  handler matches fails instead of reaching the real network.

```ts
import { http, HttpResponse } from "msw";

import { useNetwork } from "../helpers/network.ts";

const network = useNetwork();

it("reads the upstream value", async () => {
  network.use(http.get("https://api.example.com/value", () => HttpResponse.json({ value: 1 })));
  // ...
});
```

## Test Durable Objects and WebSockets

`openSocket(url, fetcher)` from `test/helpers/sockets.ts` sends an upgrade through the Worker
entry, or through any function that answers a `Request`, and accepts the socket. It throws when
the response isn't a `101`. Call `useSockets()` at the top of the file, so that every socket a
test leaves open closes after the test.

- `send(value)` sends a string or an `ArrayBuffer` as it is, and any other value as JSON.
- `next(timeoutMs)` waits for the next message and parses a JSON text message. It rejects when no
  message arrives within the timeout, 2 seconds by default.
- `closed()` resolves with the close code and reason.

The upgrade carries only the `Upgrade` header. To send another header, such as `Origin`, pass a
fetcher that sets it.

`cloudflare:test` reaches an object through a stub, for a class that `src/worker.ts` exports. Read
[Test APIs](https://developers.cloudflare.com/workers/testing/vitest-integration/test-apis/) for
the full list:

- `runInDurableObject(stub, (instance, state) => ...)` runs a function inside the object, such as
  one that seeds or reads storage.
- `runDurableObjectAlarm(stub)` runs the object's alarm now, if one is set, and returns whether it
  ran. Fake timers don't fire alarms, as
  [Known issues](https://developers.cloudflare.com/workers/testing/vitest-integration/known-issues/)
  describes, so use it instead.
- `evictDurableObject(stub)` discards the object's memory and keeps its storage. A socket that the
  object accepted with `acceptWebSocket` stays open, as it would through hibernation. With
  `{ webSockets: "close" }`, the client saw close code 1006 in a test here.
- `listDurableObjectIds(namespace)` returns the IDs of the objects created in a namespace. It needs
  an `env` binding, such as `env.ROOM`. In a test here, it failed with `exports.Room`.

An object keeps its storage for the rest of the test file, so give each test its own name. Socket
tests pass under the default isolation and under `--no-isolate`.

This example tests the `Room` class and route from
[Add a class to this project](realtime.md#add-a-class-to-this-project):

```ts
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { expect, it } from "vitest";

import { openSocket, useSockets } from "../helpers/sockets.ts";

useSockets();

const ORIGIN = "http://example.com";
const fromOwnPage = (request: Request) => {
  request.headers.set("Origin", ORIGIN);
  return exports.default.fetch(request);
};

it("keeps the socket through an eviction", async () => {
  const socket = await openSocket(`${ORIGIN}/rooms/evict/socket`, fromOwnPage);
  socket.send({ type: "hello" });
  expect(await socket.next()).toEqual({ type: "hello" });
  await evictDurableObject(env.ROOM.getByName("evict"));
  socket.send({ type: "again" });
  expect(await socket.next()).toEqual({ type: "again" });
});

it("deletes the storage when the alarm runs", async () => {
  const stub = env.ROOM.getByName("expire");
  await runInDurableObject(stub, async (_room, state) => {
    await state.storage.put("started", true);
    await state.storage.setAlarm(Date.now() + 60_000);
  });
  expect(await runDurableObjectAlarm(stub)).toBe(true);
  expect(await runInDurableObject(stub, (_room, state) => state.storage.get("started"))).toBe(
    undefined,
  );
});
```

With `ctx.exports`, a test reaches the class through `exports.Room` from `cloudflare:workers`
instead of `env.ROOM`.

<!-- @starter:mcp -->

## Test MCP tools

`createMcpClient(fetcher, options)` from `test/helpers/mcp.ts` is a small JSON-RPC client for the
Streamable HTTP transport. It works with any function that takes a `Request` and returns a
`Response`, reads both JSON and Server-Sent Events bodies, and checks each result's shape:

- `initialize()`, `listTools()`, and `callTool(name, args)` return the checked `result`.
- A JSON-RPC error throws `JsonRpcError`, and a non-2xx status throws an `Error` with the body.
- `post(method, params)` returns the raw response, for tests of status codes and headers.
- `resultText(result)` returns the text of a tool result's first content block.

[mcp.md](mcp.md#test-a-tool) explains which client to use for a tool test and has a worked
example.

<!-- @starter:end -->

<!-- @starter:oauth -->

`createOAuthMcpClient(accessToken)` points the client at `/mcp` through the Worker entry with an
OAuth access token.

## Test the OAuth flow

`test/helpers/oauth.ts` drives the real flow through the Worker entry, the way an MCP client and a
browser would, with GitHub replaced by MSW:

| Helper                                                   | What it does                                                                                                           |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `registerClient(name)`                                   | Registers a public client with `POST /register` and returns its client ID.                                             |
| `openConsent(name)`                                      | Registers a client and opens `GET /authorize` with PKCE.                                                               |
| `consentHandle(page)`                                    | Reads the consent handle from the page.                                                                                |
| `submitConsent(authorization, handle, decision, scopes)` | Posts the consent form with the browser's cookies.                                                                     |
| `approveConsent(name)`                                   | Opens the consent page, approves it, and returns the GitHub redirect.                                                  |
| `githubHandlers(user, calls)`                            | MSW handlers for GitHub's token endpoint and `GET /user`. The token endpoint accepts only the code `test-github-code`. |
| `githubCallback(authorization, params)`                  | Calls `GET /callback` the way GitHub's redirect would.                                                                 |
| `exchangeCode(authorization, code)`                      | Exchanges the code at `POST /token`.                                                                                   |
| `refreshToken(authorization, token)`                     | Sends a refresh token and returns the raw response.                                                                    |
| `mintAccessToken()`                                      | Runs the whole flow and returns an access token for `/mcp`.                                                            |
| `CookieJar`                                              | Keeps the cookies a browser would between requests.                                                                    |

`mintAccessToken()` needs `useNetwork()` with `githubHandlers()` in place, and an
`ALLOWED_GITHUB_LOGINS` that admits the user, which `useAuthVars()` sets up:

```ts
const network = useNetwork();
useAuthVars();

it("calls a tool as the GitHub user", async () => {
  network.use(...githubHandlers());
  const client = createOAuthMcpClient(await mintAccessToken());
  // ...
});
```

<!-- @starter:end -->

<!-- @starter:access -->

## Test Cloudflare Access

`createAccessIssuer()` from `test/helpers/access.ts` creates a fake Access issuer with its own
RS256 key pair and a random team domain:

- `issuer.certs` is an MSW handler that serves the public key at the team's certificates URL.
- `issuer.sign(claims, options)` signs an application token. The options change the audience, the
  issuer, or the expiry, or sign with an untrusted key or with HS256, to test rejections.

Each issuer has its own team domain, and the Worker caches signing keys per team domain, so no
test reuses another test's keys. A test enables the network, adds `issuer.certs`, sets the vars with
`useAccessVars()`, and sends the signed token in `Cf-Access-Jwt-Assertion`, as
`test/http/access.test.ts` does.

<!-- @starter:end -->

<!-- @starter:web -->

A private-site test also sets `WEB_ACCESS` to `private` with `useWebAccess()`, as
`test/web/account.test.ts` does.

<!-- @starter:end -->

<!-- @starter:d1 -->

## Test D1

`env.DB` is a local D1 database. Each test file starts with its own empty database, and
`test/helpers/d1.ts` applies every migration in `migrations/` to it before the file's tests run.
Rows that a test writes stay for the rest of the file, so give each test its own rows, or delete
them in `afterEach`.

`vitest.config.ts` reads the migrations with `readD1Migrations()` from `@cloudflare/vitest-plugin`
and passes them as the `TEST_MIGRATIONS` binding, because the setup file runs in workerd, which
can't read the file system. The setup file applies them with `applyD1Migrations()` from
`cloudflare:test`. A new migration needs no test setup. `test/d1/database.test.ts` checks that
every migration is applied.

<!-- @starter:end -->

## Logs in tests

`src/lib/log.ts` writes to `console`, so tests that expect a warning or an error spy on the
console method and parse the JSON line. Restore spies with `vi.restoreAllMocks()` in `afterEach`.
