# Repository instructions

- Whenever you make changes to this repository, update `body.md` with concise release notes describing those changes.
- Keep `README.md` focused on project installation, configuration, usage, and operator guidance. Include setup and release instructions for the template's version automation.
- Update `SECURITY.md` whenever changes affect security boundaries, invariants, deployment security, or workflow security.
- Create development branches from `develop` and merge completed work back into `develop`. Accumulate features, changes, and fixes there, then merge `develop` into `pre-release` to publish a release candidate. Merge `pre-release` into `main` for a stable release, so every change flows `develop` → `pre-release` → `main`.
- Never let automated Conventional Commit versioning select a new major version. Only when the user explicitly requests a major release, create or update `.github/release-major-version` with the requested positive major number; otherwise leave that file absent.
- Keep the release notes user-facing and accumulate entries for all changes made between merges from `pre-release` into `main`.
- Do not overwrite or remove existing release-note entries during that development cycle. Reset `body.md` only after a `pre-release`-to-`main` merge, when beginning notes for the next release cycle.
