## Summary

<!-- Describe the change and why it is needed. -->

## Related issue

<!-- Link the issue, for example "Closes #123". Write "None" when there is no issue. -->

## Type of change

- [ ] Bug fix
- [ ] New feature or behavior change
- [ ] Refactor with no behavior change
- [ ] Documentation
- [ ] Dependency update
- [ ] Other

## How it was tested

<!-- List the commands you ran and the scenarios you exercised, including platform and device or transport when relevant. -->

## Checklist

- [ ] Branched from `develop` and targets `develop`
- [ ] Commit messages follow Conventional Commits and do not request a major version bump
- [ ] `npm run check` and `npm test` pass
- [ ] `cargo test` passes in `src-tauri` when the backend changed
- [ ] `body.md` has a concise, user-facing release-note entry for this change
- [ ] `SECURITY.md` is updated when the change affects trust boundaries, security invariants, deployment security, or workflow security
- [ ] No passwords, private keys, tokens, or sensitive terminal output are included in the diff, screenshots, or logs
- [ ] New or changed behavior is covered by tests
