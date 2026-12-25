# AGENTS.md

<!-- BEGIN:nextjs-agent-rules -->
## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->

## What this is

Cards Against AI: a Cards Against Humanity-style party game (real-time rooms, async tables, solo bots). Next.js 16 (App Router) + React 19 + TypeScript + Tailwind 4, Supabase for realtime/persistence, static export (`output: 'export'`).

## Commands

```bash
npm install
npm run dev      # next dev
npm run build    # next build (static export -> out/)
npm run start    # next start
npm run lint     # eslint
npx playwright test   # e2e suite in e2e/
```

## CI / Deploy

- `deploy.yml` (push): `npx next build` with `GITHUB_PAGES=true` (sets basePath/assetPrefix `/cards-against-ai/`) → deploys `out/` to **GitHub Pages** (mirror; primary site is cards.tinyinternet.company).
- `azure-static-web-apps-*.yml`: Azure Static Web Apps build/close-PR workflow.
- `supabase/` holds migrations and edge functions — apply those through Supabase, not the web build.

## Architecture & pitfalls

- `src/app` (routes), `src/components`, `src/contexts` (game state), `src/data` (decks), `src/hooks`, `src/lib`, `src/types`.
- E2E specs in `e2e/` cover game flow, async play, dialogs, viewport fit, clipping, accessibility, and visual audits — run them for UI changes.
- Static export: no server routes; anything dynamic must go through Supabase (client) or edge functions.
- `images: { unoptimized: true }` is required by the export — don't use the Next Image optimizer.
- `sharp` is an optionalDependency with a `next.sharp` override; keep that wiring intact.
- Existing `CLAUDE.md` just references this file — keep guidance here, not there.
