# Wave plan: read-only MCP server with Better Auth OAuth

The decision is #30 (draft in `mcp-decision-30-draft.md`, to be copied into `.wayfinder/tickets/` by the owner). It was written on 2026-11-26 against `9f53d30`. Line numbers are hints, so re-check them before acting.

**Already in place, so not planned again:**
- Server routes beside server fns: `src/routes/api/health.ts`, `src/routes/api/auth.$.ts`.
- CSRF only on server fns: `src/start.ts` filters on `handlerType === 'serverFn'`, so `/mcp` POSTs aren't blocked.
- Building a context from a user: `buildSessionContext` in `src/server/sessionContext.ts` reads only `user.id`, `email` and `name`, and already rejects archived workers.
- Role checks and money stripping inside services (rules 4 and 5).

**No config files change.** `wrangler.jsonc` keeps `main: @tanstack/react-start/server-entry` and `nodejs_compat` is already on. Only `package.json` gains dependencies, which #30 authorises.

## 1. Decision and spike (S)

The package names and Workers support are the biggest unknown, so they get settled before any code lands on `main`.

- **Record #30 (owner).** Copy the draft into `.wayfinder/tickets/30-mcp-server.md` and add the index line to `map.md`.
- **Spike on a throwaway branch.** Confirm that the Better Auth OAuth provider package (expected to be `@better-auth/oauth-provider`, version matched to `better-auth` 1.7.x) works with the Drizzle adapter on D1. Confirm that `@modelcontextprotocol/sdk` has a fetch-based Streamable HTTP server transport that runs in workerd without Node streams. Confirm that Start file routes can serve `/.well-known/...` (escaped as `src/routes/[.]well-known/`). ⚠ Risk: if the OAuth provider needs something D1 can't do, such as transactions (#15), stop and report.

**Exit criterion:** #30 recorded, and a short note in this file with the confirmed package names, versions and the transport class name.

## 2. Better Auth as OAuth provider (M)

MCP clients can't connect until there's an authorization server to send them to.

- **Plugin.** Add the OAuth provider plugin (and `jwt` if it needs it) to `plugins` in `src/server/auth.ts:81`, next to `admin()`. Use `APP_URL` from `getEnv()` as the issuer, with nothing read at module scope (rule 1). Allow dynamic client registration and require PKCE. The only scope is `timesheets:read`.
- **Schema.** Add the plugin's tables to `drizzle/schema.ts` and run `npm run db:generate` to create `0011_*`. Never hand-edit the migration.
- **Consent page.** Add a new route such as `src/routes/oauth.consent.tsx` that shows the client name and scope, with Allow and Deny. It's a `@tanstack/react-form` form (rule 8) using the design tokens.
- **Login round-trip.** `/login` has to return to the authorize URL after sign-in. Check how it handles redirects today and extend it only as far as this needs. ⚠ Risk: an open redirect. Only allow same-origin return URLs.
- **Metadata.** Serve `/.well-known/oauth-authorization-server` from the plugin's metadata helper.
- **Tests.** An integration test for registration, authorize with PKCE, code exchange and the token, ending in a valid access token for the seeded operator. Another test checks that a wrong `code_verifier` is rejected.

**Exit criterion:** green gate. In the dev server, MCP Inspector's auth flow completes against `localhost:3000` and gets a token.

## 3. `/mcp` endpoint and context from the token (M)

This is one end-to-end path with a trivial tool, so the auth wiring is proven before the tool list grows.

- **Token to context.** Add `src/server/mcp/session.ts`. It verifies the bearer token through the plugin, loads the `user` row and calls `buildSessionContext`. Missing or expired tokens throw `HttpError(401, 'UNAUTHENTICATED')`.
- **Route.** Add `src/routes/api/mcp.ts` or `src/routes/mcp.ts` (pick the path the spike found clients expect), with POST/GET/DELETE handlers that run a stateless MCP server per request. A 401 carries `WWW-Authenticate: Bearer resource_metadata="<APP_URL>/.well-known/oauth-protected-resource"`.
- **Protected-resource metadata.** Serve `/.well-known/oauth-protected-resource`, naming the authorization server and `timesheets:read`.
- **Error mapping.** `HttpError` becomes a tool result with `isError: true` and text like `FORBIDDEN_TARGET (workerId)`. Anything else is logged and returned as a generic error, so no stack traces reach the client.
- **One tool, `whoami`.** It returns name, roles and supervisee count. That's enough to prove the context.
- **Tests.** No token gives a 401 with the header. A token for an archived worker gives an error. A valid token's `whoami` matches `asUser('operator')`.

**Exit criterion:** green gate. MCP Inspector connects and calls `whoami` as the seeded operator and as admin.

## 4. Read tools (M)

This is the actual value. Each tool is a few lines because the services already do the work.

- **Tools.** Put them in `src/server/mcp/tools.ts`, one per service call, with input schemas reused from `src/lib/schemas/` where a schema exists:
  - `my_day` → `listDay`
  - `my_weeks` → `listMyWeeks`
  - `week_detail` → `getWeekForApproval`
  - `team_weeks` → `listTeamWeeks`
  - `pending_approvals` → `listPendingWeeks`
  - `reconciliation` and `per_job` → `reconciliation`, `perJob`
  - `my_leave` → `myLeave`
  - `my_assignments` → `listAssignments`
- **Role-aware listing.** Only list tools the context's roles can use, so operators never see `pending_approvals` or the reports. The service still checks (rule 4).
- **Descriptions.** Tool and field descriptions use the #29 vocabulary (entry, On the clock, Overlap, Total of entries).
- **Money test.** Call every tool as operator and walk the output recursively to assert there's no key containing `cents` or `rateCents` (rule 5). Run the same calls as billing and assert the keys are there.
- **Scope test.** A token without `timesheets:read` gets no tools.

**Exit criterion:** green gate, and the money test covers every registered tool. It should fail if a new tool is added without being in the list it walks.

## 5. Real client check and connected apps (S)

- **Real client.** Connect Claude through a custom connector against a tunnel to dev, or a preview deploy. Ask it for this week's hours and a pending approval, as operator and as billing.
- **Connected apps.** A small section on the account menu or settings page lists the user's authorised MCP clients with a Revoke button, using the plugin's consent and token APIs. Admins can revoke any user's.
- **README.** A short section on connecting an MCP client.

**Exit criterion:** green gate. A real client works end to end, and revoking stops its next call with a 401.

## Why this order

The spike comes first because package or D1 problems would change every later wave. The OAuth provider has to exist before the endpoint can return a 401 that points to it. `whoami` proves the token-to-context path with nothing else in the way, so wave 4 is only service wiring plus the money test.

## What can slip

Waves 1 to 4 are the feature. Wave 5's revoke UI can wait, because archiving a worker already cuts access. Until it ships, token expiry is the only other way to end a session, so keep access tokens short-lived. Write tools aren't in this plan and need a follow-up to #30 first.
