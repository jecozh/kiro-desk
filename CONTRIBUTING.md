# Contributing to Kiro Desk

Thank you for contributing!

## Development Setup

Requires Node 24+ and `kiro-cli` 3.x.

```bash
unset NODE_ENV
npm install
KIRO_DESK_TOKEN=dev npm run dev
```

## Checks Before Opening a PR

```bash
npm run build
npm run typecheck
npx tsc -p shared/tsconfig.json --noEmit --noUnusedLocals --noUnusedParameters
npx tsc -p server/tsconfig.json --noEmit --noUnusedLocals --noUnusedParameters
npx tsc -p web/tsconfig.json --noEmit --noUnusedLocals --noUnusedParameters
npm test
```

## Pull Request Guidelines

- Keep PRs small, focused, and easy to review.
- Never weaken file permissions (`0600`), token storage/comparison, or `fileRoot` confinement.
- Keep `README.md` and `README.vi.md` updated when user-facing behavior or configuration changes.
- See [AGENTS.md](AGENTS.md) for architecture notes and testing conventions.
