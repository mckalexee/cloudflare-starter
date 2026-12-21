# cloudflare-starter

One Cloudflare Worker with Hono in front. The README says what the project is and how to run it.
This file holds what you need to change it well.

Halves present: MCP endpoint (OAuth), web app.

<!-- @starter:mcp -->

The MCP endpoint is `/mcp`.

<!-- @starter:end -->

<!-- @starter:oauth -->

The OAuth provider in `src/auth` guards it, and users sign in with GitHub.

<!-- @starter:end -->

<!-- @starter:web -->

The web app is React Router 8 behind Hono, and Cloudflare Access can make it private.

<!-- @starter:end -->

<!-- @starter:template -->

> [!NOTE]
> This is the template before setup, so sign-in isn't chosen yet. The GitHub sign-in that these
> files describe is only the example that the template ships with. `SETUP.md` asks the person how
> people sign in.

<!-- @starter:end -->

## How to work

Make a change that one sentence describes fully right away, and run `pnpm verify`. Take anything
larger through these phases, in order. [docs/workflow.md](docs/workflow.md) has the detail.

1. **Investigate.** Research facts and decide engineering yourself. Ask the person what users see
   or can do, one question at a time, until you're 95% sure of what they want.
2. **Plan.** Write the plan to `.plans/<topic>.md` before you write any code, with each task as a
   brief for a subagent.
3. **Review the plan.** Fresh subagents find what it missed. Verify each finding yourself, and
   never let one change what the person decided.
4. **Play back.** Tell the person what you'll build, and wait for a yes.
5. **Implement.** Subagents write the code when your harness has them. Give each task to a fresh
   one with a brief that stands alone, and verify each result yourself.
6. **Deliver.** Open a pull request, and give the person its Preview URL. The person merges.

The main thread holds the goal, the plan, and the decisions. Delegate the reading, the research,
the implementation, and the reviews to subagents when your harness has them. Build what the plan
names, with what the project already has.

## Commands

```sh
pnpm install                         # also runs pnpm typegen
pnpm dev                             # http://localhost:5173, secrets from .dev.vars
pnpm verify                          # format, lint, typecheck, tests, build, deploy dry run
pnpm test:watch                      # tests in watch mode
pnpm test:coverage                   # istanbul coverage report in coverage/
pnpm test test/http/healthz.test.ts  # one test file
pnpm fmt                             # fix formatting
pnpm typegen                         # regenerate the generated types
# @starter:d1
pnpm db:migrate                      # apply migrations/ to the local D1 database
# @starter:end
pnpm tail                            # stream the deployed Worker's live logs
```

- A change is done when `pnpm verify` passes. Run it before you report a change as finished.
- Never deploy unless the user asks you to. To deploy by hand, run `pnpm run deploy`, never
  `pnpm deploy`, which is a built-in pnpm command. A push to `main` deploys through
  `.github/workflows/deploy.yml` once the repository variable `DEPLOY_ENABLED` is `true`.
- Each pull request gets a Worker Preview named `pr-<number>`, and a comment with its URL.

## Layout

`src/worker.ts` is the composition root, the only module that knows about every area. Import a
module outside the current directory through its `#` subpath with the file extension, such as
`#lib/log.ts`. [docs/conventions.md](docs/conventions.md#file-layout-and-naming) has the rules.

<!-- @starter:mcp -->

`src/mcp` and `src/auth` never import `src/web`, `react`, or `react-router`. Oxlint enforces it,
so a project can delete the web app without breaking the MCP endpoint.

<!-- @starter:end -->

## Checklists

<!-- @starter:mcp -->

### Add an MCP tool

1. Create a module in `src/mcp/tools/` that exports a `defineTool()` registration.
2. Name it `<area>_<verb>_<noun>`. Write the description in four parts: when to call it, what
   the inputs mean, what it changes, and what it returns. Set `effect` and `openWorld`
   honestly, and set `scope` when it reads or changes the user's data. A new scope goes in
   `SCOPES` and `SCOPE_DESCRIPTIONS` in `src/env.ts`.
3. Add it to the array in `src/mcp/tools/index.ts`. The server instructions list it on their own.
4. Add tests in `test/mcp/`.

[docs/mcp.md](docs/mcp.md) has a worked example of a tool and its test.

### Replace the example tools

Change these together: the tools in `src/mcp/tools/`, their tests in `test/mcp/`, `SCOPES` and
`SCOPE_DESCRIPTIONS` in `src/env.ts`, `INSTRUCTIONS` in `src/mcp/instructions.ts`, and what
`README.md` and `docs/mcp.md` say about the example tools.

<!-- @starter:end -->

<!-- @starter:web -->

### Add a route

- HTTP route: add it to a router in `src/http/routes/`, mount it in `src/http/index.ts` before
  the catch-all, and throw `HttpError` for failures. Add `requireIdentity()` for a private route.
- Web page: add a module in `src/web/routes/` and an entry in `src/web/routes.ts`. On a private
  site, it needs an Access identity unless its pattern is in `PUBLIC_PATHS` in
  `src/web/public-paths.ts`, which ships empty. A page that replaces the home page is private too.
- Add tests in `test/http/` or `test/web/`.

<!-- @starter:end -->

### Add a binding, var, or secret

1. Declare it at the top level of `wrangler.jsonc`.
2. Declare it again in the `previews` block. Previews inherit nothing from production.
3. For a secret, add its name to `secrets.required`, which you create if it's missing, describe
   it in `.dev.vars.example`, and give it a test value in `vitest.config.ts`.
4. Run `pnpm typegen`.
5. Tell the user to set the production secret before the next deploy. `wrangler deploy` fails
   while a required secret is missing. [docs/deploy.md](docs/deploy.md) covers Preview secrets.

### Add live updates or multiplayer (a Durable Object or a WebSocket)

1. Read [docs/realtime.md](docs/realtime.md) before you plan, then the pattern pages that it names.
2. Put each class in its own directory under `src/`, and export it from `src/worker.ts`. Only a
   test that reaches the object catches a missing export.
3. Declare the class under the top-level `exports` in `wrangler.jsonc`, not `migrations`, and
   don't repeat it under `previews`.

<!-- @starter:d1 -->

### Add a migration

1. Run `pnpm exec wrangler d1 migrations create DB <name>`, and write the SQL in the new file.
2. Run `pnpm db:migrate` to apply it to the local database that `pnpm dev` reads. Tests apply it
   on their own.
3. Add tests that use the new schema through `env.DB`.

A pull request applies it to the shared Previews database before its Preview deploys, and a merge
to `main` applies it to production before the deploy.

<!-- @starter:end -->

## Invariants

- Never log a token, secret, cookie, or other credential. Log an ID to say who made a request.
- pnpm refuses a dependency version that's younger than one day. To use one, commit its
  `minimumReleaseAgeExclude` entry in `pnpm-workspace.yaml`, or pick an older version.

<!-- @starter:mcp -->

- `pnpm dev` loads a `.dev.vars` key only if `secrets.required` lists it or it overrides a var.
  Tests bind fixed values over every var and required secret, so `.dev.vars` doesn't affect them.
- `McpAgent` is deprecated and banned by oxlint. Serve MCP through `src/mcp/handler.ts`.
- Per-user KV keys start with `user:<id>:`, so they stay apart from every other record in the
  namespace.

<!-- @starter:end -->

<!-- @starter:oauth -->

- Auth handlers read the provider's helpers from `c.env.OAUTH_PROVIDER`, never from the `env` in
  `cloudflare:workers`, because the provider adds them only to the `env` of each request.
- The consent page lives in `src/auth/consent.ts` and renders with `hono/html`, which escapes
  every value. Keep it in `src/auth`.
- `MCP_RESOURCE` must equal the URL that clients use for `/mcp`, because every token is bound to
  it. Local requests and `workers.dev` Previews derive it from the request instead.
- An empty `ALLOWED_GITHUB_LOGINS` denies everyone. `*` admits every GitHub account.

<!-- @starter:end -->

<!-- @starter:access -->

- Identity goes through `src/http/access.ts`. `ctx.access` is absent behind the static assets
  router in production, so `access.ts` verifies the `Cf-Access-Jwt-Assertion` header itself.
  Don't read `ctx.access` anywhere else.
- `access.dev.aud` in `wrangler.jsonc` must equal `ACCESS_AUD`, or `pnpm dev` has no identity.

<!-- @starter:end -->

<!-- @starter:d1 -->

- Never apply migrations with `--remote` by hand, and never run `wrangler d1 delete` or
  `wrangler d1 execute --remote` with a binding name inside the repository. Wrangler resolves a
  binding name from the top-level `d1_databases`, so `DB` means production.
- Migrations are additive: add tables and columns, and don't rename or drop one in the change that
  stops using it. Every Preview shares one database, and a pull request's migration lands there
  before it merges.
- `PREVIEW_DB` exists only in `wrangler.preview-migrations.jsonc`, so a command that names it
  without `--config` fails instead of reaching production.

<!-- @starter:end -->

<!-- @starter:web -->

- `WEB_ACCESS` alone decides whether the web app is private. It has the same value in `vars` and
  `previews.vars`.

<!-- @starter:end -->

## Writing

Follow [docs/conventions.md](docs/conventions.md) for structure, comments, errors, logging, and
prose: a header comment in every source file, prose JSDoc without tags on exports, comments that
explain why, and the Google developer documentation style with no em dashes.

Topic guides:

- [docs/workflow.md](docs/workflow.md): the phases, delegation, and reviews.
- [docs/deploy.md](docs/deploy.md): secrets, Previews, the API token, and Renovate.
- [docs/testing.md](docs/testing.md): the test runtime and helpers.
- [docs/realtime.md](docs/realtime.md): live updates, WebSockets, and Durable Objects.

<!-- @starter:mcp -->

- [docs/mcp.md](docs/mcp.md): tool design and a worked example.
- [docs/auth.md](docs/auth.md): how MCP clients authenticate.

<!-- @starter:end -->

<!-- @starter:web -->

- [docs/web.md](docs/web.md): the web app, identity, and the Cloudflare Access applications.

<!-- @starter:end -->

<!-- @starter:d1 -->

- [docs/d1.md](docs/d1.md): the D1 databases, migrations, and the shared Previews database.

<!-- @starter:end -->
