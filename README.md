# AutoBugFix (BugFlow AI)

AI Bug Detection & Management Platform — a full-stack developer tool combining AI-powered bug analysis, interactive Kanban-style bug tracking with priority triage, sprint/milestone planning, and a debugging lab for testing common security and structural code issues.

## Features

- **Issue Board** — Kanban board for filing, filtering, and transitioning bug tickets across a triage → diagnostics → QA → resolved pipeline
- **AI Automated Triage** — AI-generated severity/priority classification and root-cause analysis for incoming bugs
- **AI Crash Diagnostics** — paste console logs/stack traces and get an AI-generated root-cause explanation
- **AI Code Scanner** — OWASP-style security auditing of pasted source files
- **Static Scan (JS/TS)** — provider-free syntax, unused-declaration, duplicate-object-property and unreachable-statement diagnostics with line/column locations; never executes source or resolves imports
- **Sandbox / Debugging Lab** — side-by-side vulnerable vs. remediated code samples with AI deep-dive explanations
- **Sprint Planner** — sprints, milestones, and burndown tracking
- **Productivity AI** — generates PR templates, test scaffolding, and Conventional Commit messages
- **Multi-tenant orgs & teams** — organizations, teams, role-based access (super-admin/org-admin/developer/QA/PM)
- **Auth & sessions** — login, session/device list, Two-Factor authentication toggle

## Tech Stack

- **Frontend:** React 19, Vite 6, Tailwind CSS 4, Recharts, Framer Motion, Lucide icons
- **Backend:** Express 4 (TypeScript), running via `tsx` in development and bundled with `esbuild` for production
- **AI:** Google Gemini (`@google/genai`) — swappable behind a single client factory in `server.ts`

## Project Structure

```
.
├── api/               # Vercel serverless entry point (wraps the Express app)
│   └── index.ts
├── src/                # React frontend
│   ├── components/     # UI components (Issue Board, Sprint Planner, AI panels, Debugging Lab, ...)
│   ├── data/            # Static/sample data
│   ├── App.tsx
│   ├── main.tsx
│   └── types.ts
├── server.ts           # Express app: REST API, AI integration, dev/prod bootstrap
├── vite.config.ts
├── vercel.json          # Vercel build/routing config
└── package.json
```

The backend keeps its data in memory (no database) — state resets whenever the server process restarts. This is intentional for a demo/reference app; see [Known Limitations](#known-limitations).

## Installation

**Prerequisites:** Node.js 18+

1. Install dependencies:
   ```
   npm install
   ```
2. Copy the example env file and set your AI provider API key:
   ```
   cp .env.example .env.local
   ```
   Then edit `.env.local` and set `AI_API_KEY` to your Gemini API key (see [Environment Variables](#environment-variables)).
3. Run the app in development mode:
   ```
   npm run dev
   ```
   The app serves both the API and the Vite-powered frontend from `http://localhost:3000`.

## Available Scripts

| Script | Purpose |
|---|---|
| `npm run dev` | Start the dev server (Express + Vite middleware) on port 3000 |
| `npm run build` | Build the frontend (`vite build`) and bundle the server (`esbuild` → `dist/server.cjs`) |
| `npm start` | Run the production build (`node dist/server.cjs`) |
| `npm run preview` | Preview the built frontend with Vite's static preview server |
| `npm run lint` | Type-check the whole project (`tsc --noEmit`) |
| `npm run clean` | Remove build output |

## Environment Variables

See [`.env.example`](.env.example) for the full list. Copy it to `.env.local` (git-ignored) and fill in real values — do not commit secrets.

| Variable | Required | Description |
|---|---|---|
| `AI_API_KEY` | Yes, for AI features | API key for the AI provider (Gemini) used by the AI triage, diagnostics, code scanner, and productivity endpoints. Without it, those endpoints return a 500 error; the rest of the app works normally. |
| `APP_URL` | No | The public URL the app is hosted at, used for self-referential links. Optional locally. |

> Note: If AI responses are malformed or diagnostics fail, ensure `AI_API_KEY` is set and valid. The app now includes a `/api/health` endpoint for quick service checks.

## API Documentation

All API routes are prefixed with `/api` and served by the Express app in `server.ts`. Selected endpoints:

| Method | Route | Description |
|---|---|---|
| `POST` | `/api/auth/login` | Log in with email/password |
| `POST` | `/api/auth/register` | Register a new user |
| `POST` | `/api/auth/toggle-2fa` | Enable/disable two-factor auth |
| `GET` | `/api/bugs` | List bugs |
| `POST` | `/api/bugs` | Create a bug |
| `POST` | `/api/bugs/triage-ai` | AI-generated severity/priority triage for a bug |
| `POST` | `/api/bugs/:id/fix-ai` | AI-generated fix suggestion for a bug |
| `POST` | `/api/ai/diagnose-logs` | AI root-cause analysis from pasted console logs/stack traces |
| `POST` | `/api/ai/productivity-generator` | Generate PR templates / tests / commit messages |
| `POST` | `/api/analyze` | AI OWASP-style security scan of submitted source |
| `POST` | `/api/lab-explain` | AI deep-dive explanation for a Debugging Lab sample |
| `GET` | `/api/health` | Basic app health and uptime check |
| `GET` | `/api/projects` / `/api/sprints` / `/api/teams` / `/api/orgs` | Project, sprint, team, and org data |
| `GET` | `/api/admin/audit-logs` | Audit log |

Full route list and request/response shapes are defined directly in `server.ts`.

## Deployment

### Vercel (frontend + API, recommended for this repo)

The repo is pre-configured for Vercel:
- `vercel.json` builds the frontend with `vite build` (served as static assets from `dist/`) and routes `/api/*` to the serverless function at `api/index.ts`, which wraps the same Express app used in development.
- Set the `AI_API_KEY` environment variable in the Vercel project settings (Project → Settings → Environment Variables).
- Because the backend keeps state in memory only, data does **not** persist across serverless invocations/cold starts on Vercel — see [Known Limitations](#known-limitations).

### Render / Railway / Fly.io (persistent Node process, recommended if you need in-memory state to persist across requests)

These platforms run `server.ts` as a normal long-lived Node process, which matches how it behaves in development:
1. Build command: `npm run build`
2. Start command: `npm start`
3. Set the `AI_API_KEY` environment variable in the platform's dashboard/secrets manager.
4. The app binds to `process.env.PORT` automatically (falling back to `3000` locally), matching what Render/Railway/Fly.io expect.

## Known Limitations

- **No real database.** All data (users, bugs, sprints, orgs, sessions) lives in in-memory arrays in `server.ts` and resets on every process restart. This is a demo/reference data layer, not production persistence.
- **Passwords stored in plaintext** in the in-memory user list — fine for a local demo, not acceptable for a real deployment without a real auth/database layer.
- **Not horizontally scalable** as-is: multiple server instances (e.g. multiple serverless invocations, or a multi-instance deployment) will not share state.
- **AI features require a valid `AI_API_KEY`**; without one, AI-dependent endpoints return HTTP 500 while the rest of the app still works.

## Future Improvements

### AI Features

- AI-powered bug severity prediction
- AI duplicate bug detection
- AI root cause analysis
- AI fix suggestions
- AI log and stack trace analysis
- One-click AI bug fixing
- AI-generated Pull Requests
- AI-powered code review assistant
- Performance optimization suggestions
- Security vulnerability detection
- Code quality scoring
- Test case generation
- Automatic unit test creation

### Code Intelligence

- Automatic code scanning for entire repositories
- Support for multiple programming languages
- GitHub, GitLab, and Bitbucket integration
- CI/CD pipeline integration
- VS Code extension
- Browser extension
- Team collaboration features
- Bug fix history and analytics

### Project Management

- Sprint management
- Kanban board
- Scrum dashboard
- Time tracking
- Project milestones

### Integrations

- GitHub integration
- GitLab integration
- Jira import/export
- Slack notifications
- Discord notifications
- Microsoft Teams integration

### Reporting

- PDF report generation
- Excel and CSV export
- Bug analytics dashboard
- Team performance reports

### User Experience

- Dark/Light mode
- Mobile application
- Progressive Web App (PWA)
- Multi-language support
- Advanced search and filters

### Security

- Two-Factor Authentication (2FA)
- Single Sign-On (SSO)
- Audit logs
- Role-based access control improvements

### Performance

- Redis caching
- Background job processing
- Real-time notifications
- Faster search indexing

### DevOps

- Docker deployment
- Kubernetes support
- CI/CD pipeline
- Monitoring with Prometheus & Grafana

### AI Auto Bug Fix Engine

- Upload a project folder or connect a GitHub repository
- Scan the entire codebase recursively
- Detect syntax errors, runtime errors, logic bugs, security vulnerabilities, code smells, and performance issues
- Support JavaScript, TypeScript, Python, Java, C++, C#, PHP, Go, Rust, and SQL
- Explain each bug in simple language with file names and line numbers
- Show buggy code and corrected code side-by-side
- Generate a unified diff before applying changes
- Allow users to Accept, Reject, or Edit each fix
- Apply fixes automatically after user approval with backup creation
- Generate Git commits automatically
- Create GitHub Pull Requests with AI-generated descriptions
- Re-run analysis after each fix to verify resolution
- Generate or update unit tests for fixed code
- Detect and remove unused imports, variables, and dead code
- Suggest performance optimizations and security improvements
- Preserve coding style and project formatting
- Avoid introducing breaking changes
- Maintain a complete history of every AI-generated fix with rollback support

#### AI Auto Bug Fix Engine Workflow

1. User uploads project or connects GitHub.
2. AI scans the entire project.
3. AI lists all detected issues.
4. AI explains each issue.
5. AI generates a safe fix.
6. User reviews the code diff.
7. User approves or rejects the fix.
8. AI updates the source code.
9. AI runs validation/tests.
10. AI commits changes and optionally creates a GitHub Pull Request.

### Existing Roadmap Targets

- Replace in-memory arrays with a real database (Postgres/SQLite) and hashed password storage
- Add automated tests (unit + integration for the API routes)
- Code-split further and lazy-load heavy chart/AI components
- Add a provider-agnostic AI client interface so other model providers can be swapped in without touching route handlers

### Recommended Next Steps

- Implement a persistent backend instead of in-memory state so data survives restarts
- Replace plaintext password storage with hashed credentials and session management
- Add end-to-end tests for API routes and core UI flows
- Build a GitHub repository connect flow and repository scanner UI
- Create explicit AI fix workflow screens for diff review, approval, and rollback
- Add feature flags for toggling AI scan, GitHub PR creation, and test generation
- Add CI pipeline configuration and basic lint/test automation

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)


### Deterministic static scan

Choose JavaScript or TypeScript in the scanner, then click **Static Scan (JS/TS)**.
Changing source, language, or the analysis profile clears prior diagnostics and abandons
the pending browser request. Results belong to the submitted editor snapshot; edit and
scan again to get current diagnostics. This does not guarantee cancellation of server
work already started, including AI provider calls.
The server analyzes a single module (up to 20,000 characters), reports up to 100
syntax, unused-declaration, duplicate-object-property or compiler-proven unreachable-statement findings and flags truncated output. Syntax includes selected compiler grammar errors for misplaced return, break, continue, yield and await, as well as missing const/destructuring initializers (TS1155/TS1182) and block-scoped redeclarations (TS2451) in the virtual ES module, even when its parser succeeds. It also reports multiple default exports (TS2528), multiple constructor implementations (TS2392), and the reserved private name `#constructor` (TS18012). Legal nested shadowing, repeated var declarations, loop bindings, TypeScript ambient declarations/merging and constructor overload signatures retain their behavior. This is not exhaustive grammar or type validation. Duplicate properties are compiler-reported repeats of literal object keys (TS1117), not arbitrary duplicate code or runtime key collisions. Unreachable means TypeScript compiler control-flow diagnostics (TS7027), such as code after an unconditional return or throw, not general dead-code or cross-file logic detection. Compiler suppression directives may affect diagnostics. It does not
send the source to an AI provider, execute it, resolve imports, perform a full
project type check, or assess security/performance. On a hosted deployment the
source is still sent to the application's server. A clean result is not proof
of correctness. Existing AI scanning remains available separately.

The browser rejects malformed successful static responses, wrong-language results,
out-of-source line/column positions and inconsistent truncation instead of
displaying misleading diagnostics or crashing. Static finding positions use
one-based lines and UTF-16 columns in the exact submitted source, including the
end-of-line or end-of-file position and a trailing empty line. A rejected response
can be retried with the same code and language. The AI scan
also validates provider JSON at the API boundary and validates successful
responses again in the browser. Missing fields, mismatched types, unknown
severity, finding lines outside the submitted source, inconsistent no-bug findings, and metrics
outside 0–100 produce a retryable error rather than a ticket or clean report.
AI finding locations are restricted to the exact source snapshot (CRLF counts as one line break, and a trailing break includes an empty line). This does not prove that an in-range location or finding is correct. AI scores and suggested refactors remain unverified model advice; no source is compiled or tested by the AI scan.

To test both built scanner HTTP endpoints without any AI or database credentials (the AI provider SDK is stubbed in the test process):
```sh
npm run build
npm run test:static
```

Run the scanner browser regressions after the production build: `npx playwright install chromium` and `npm run test:browser`. They use a local server and no AI or database credentials.
