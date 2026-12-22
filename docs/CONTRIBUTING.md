# Contributing

1. Install the prerequisites in [`WINDOWS_SETUP.md`](WINDOWS_SETUP.md) (or the Linux equivalents).
2. `pnpm install`, then `pnpm run lint`, `pnpm run format`, `pnpm run typecheck`, `pnpm run test` before you push.
3. Keep the core pure: `packages/core` must not import storage, connectors, Forge or the UI.
4. Every security-relevant change needs a regression test that fails without the change.
5. Never weaken or delete a passing test to make a change pass. Explain any test change in the pull request.
6. Record results honestly in `DEVELOPMENT_STATUS.md`. Do not mark an unverified feature as working.
