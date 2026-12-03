# Web client

The React and TypeScript application uses Vite to forward same-origin `/api` requests to FastAPI. Follow the [installation manual](../docs/installation-manual.md) to run both services, create accounts and seed synthetic cases.

For local frontend development, use Node 22.19 or later in the 22.x line and pnpm 10.34.3. With the API running on port 8000, run the following commands in this directory.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Open the address printed by Vite. `pnpm typecheck`, `pnpm test:ci` and `pnpm build` check the types, run the test suite with coverage and build the production client. [Browser tests](e2e) include sign-in, source-file review, case management and payment reconciliation. The default build connects to the real API. Set `VITE_DESIGN_REVIEW=1` only to open the separate fixed-data storyboard.
