# apps/admin — Tanks Admin (stage 5b)

Next.js admin panel for the game: accounts (Auth.js), match history and stats, balance editing with versioning, hot
reload into running battles, live server overview. Setup and flows: [docs/admin.md](../../docs/admin.md)
(progression / economy: [docs/progression.md](../../docs/progression.md)).

```bash
pnpm dev:admin                              # http://localhost:3000 (root .env: ADMIN_PASSWORD, ADMIN_TOKEN, ...)
pnpm --filter @tanks/admin test             # versions, accounts / roles, match records on temp SQLite files
pnpm --filter @tanks/admin e2e              # Playwright: admin + game server on ports 3100 / 2610 (SCREENSHOTS=1 for docs)
pnpm --filter @tanks/admin db:generate      # new migration after editing src/db/schema.ts
pnpm --filter @tanks/admin db:studio        # browse the database
```

Layout:

| Path | What |
|---|---|
| `src/db/schema.ts`, `drizzle/` | `config_versions`, `users`, `matches`, `match_players` (Drizzle, SQLite) and migrations; applied + seeded (balance v1, first admin) on first use (`src/db/client.ts`). |
| `src/auth.ts`, `src/lib/authz.ts`, `src/lib/access.ts` | Auth.js config; `requireUser` / `requireAdmin` (role re-read from the DB); which pages a role may open. |
| `src/lib/users.ts`, `password.ts`, `tokens.ts` | Accounts, scrypt hashes, signed game tokens. |
| `src/lib/matches.ts` | Store a posted round (idempotent), list / filter, rows for the shared aggregation. |
| `src/app/api/matches`, `src/app/api/game/*` | Machine API for the game server (Bearer `ADMIN_TOKEN`): match records, game login / verify / profile. |
| `src/app/(panel)/matches`, `stats`, `players`, `profile`, `accounts` | History and stats pages (`src/components/stats/`). |
| `e2e/` | Playwright specs, fixture (test-only accounts) and the demo seed (simulated rounds). |
| `src/lib/versions.ts` | Draft → publish → rollback, validated with the shared Zod schema (`parseGameConfig`). No Next.js inside: unit-tested. |
| `src/lib/game-server.ts` | Client of the game server API (`/api/status`, `/api/reload`). |
| `src/app/actions.ts` | Server Actions: balance (admin only), accounts, own profile, login / logout. |
| `src/app/api/config/active` | What the game server pulls (Bearer `ADMIN_TOKEN`). |
| `src/proxy.ts` | Auth.js session guard on every page; players are sent home from admin-only pages. |
| `src/components/balance/` | The editor: `useEditor` (state, validation, diff), panels, analytics, publish, history. |
| `src/lib/fields.ts` | Labels / units / degree display of config fields (validation stays in the schema). |

Notes:
- Analytics formulas (DPS, TTK, DPS by range) live in `@tanks/shared` (`config/analytics.ts`), match-history stats in
  `mode/aggregate.ts` — never here.
- Postgres later: a pg-core twin of `src/db/schema.ts` + another Drizzle driver; queries stay the same.
- TypeScript 7 has no JS API, so `next build` skips its type check (`typescript.ignoreBuildErrors`); `pnpm typecheck`
  checks the app with `tsc`.
