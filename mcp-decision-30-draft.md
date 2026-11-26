---
id: 30
title: "MCP server with Better Auth OAuth login"
labels: [wayfinder:grilling]
status: closed
assignee: wayfinder
blocked-by: []
---

<!-- Draft for the owner. Copy to .wayfinder/tickets/30-mcp-server.md and add the index line at the bottom to map.md "Decisions so far". -->

## Question

Should the app expose its data to MCP clients (Claude and others), and if so, how do those clients log in, where does the endpoint live, and what may it do in v1?

## Decision

- **Login is Better Auth acting as an OAuth 2.1 provider.** MCP clients register dynamically, use authorization code with PKCE, and the user signs in on the existing `/login` page, then approves a consent screen. No API keys and no personal access tokens. Email and password stay the only sign-in method (#8).
- **The MCP client acts as the human user who approved it.** Each request rebuilds a `SessionContext` from the token's user through `buildSessionContext`, so roles, supervisees and archive status are read from the DB on every call (#8). Archiving a worker cuts off their MCP access on the next request. Agent workers still never authenticate (#8).
- **The endpoint is a Start server route, not a new framework.** `/mcp` (Streamable HTTP, stateless) and the `/.well-known/*` metadata live in `src/routes/`, alongside `/api/health` and `/api/auth/$`. This is the "future cross-origin consumer" case #10 reserved server routes for. No Hono, and no change to `wrangler.jsonc` `main`.
- **Tools are thin wrappers over services.** Every tool calls an exported `src/server/services/*.ts` function with `deps()` and the token's context, so it has the same shape as a server fn (#10, #20). No tool gets its own query. Role checks happen inside the service as they do now (rule 4). Rule 5 money stripping applies because operators get exactly what the service returns.
- **v1 is read-only.** One scope, `timesheets:read`. The tools cover the user's own day, their weeks, the team's weeks and pending approvals (when the role allows it), reports (billing/admin), their leave and their assignments. Write tools are out of scope for v1 (see Implications).
- **Errors.** A thrown `HttpError` becomes an MCP tool error whose text carries the stable code and field (#25). A missing or invalid token gets a 401 with a `WWW-Authenticate` header that points to the protected-resource metadata, as the MCP auth spec requires.

## Implications

- **#4 schema:** Better Auth's OAuth provider tables (clients, tokens, consents) are added to `drizzle/schema.ts` and migrated with `npm run db:generate`. Timestamps follow #19 where the adapter allows it. Where Better Auth owns the column shape, as it does for `user` and `session`, its shape stands.
- **#5 roles:** there's no new permission. An MCP token can never do more than the user's session, and `timesheets:read` limits it further to read services.
- **#8 auth:** OAuth is added on top of email and password. It isn't a new way to sign in.
- **#10 API:** `/mcp` and `/.well-known/oauth-authorization-server` and `/.well-known/oauth-protected-resource` join `/api/health` as public endpoints. CSRF is unaffected because `start.ts` only applies it to server fns.
- **Out of scope, "Agent auto-entry of hours":** read-only v1 doesn't touch this. A later write scope (`timesheets:write`, to log entries or submit weeks) would let an AI client enter hours for its user. That needs its own decision revisiting this line before any write tool ships. The write tools would go through the full guard order (rule 3).
- **Dependencies:** this adds Better Auth's OAuth provider plugin and `@modelcontextprotocol/sdk`. Confirm the exact package names and Workers compatibility in a spike before the build waves.

---

Index line for `map.md`:

- [MCP server with Better Auth OAuth login](tickets/30-mcp-server.md): read-only MCP at `/mcp` as a Start server route (no Hono); Better Auth as OAuth 2.1 provider (dynamic registration, PKCE, consent on existing login); the client acts as the approving human, with `SessionContext` rebuilt from the token every request; tools are thin service wrappers, so rules 4/5 hold unchanged; one scope `timesheets:read`. **Refines #8/#10**; write tools need a follow-up decision against "Agent auto-entry of hours".
