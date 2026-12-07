# Security

Report suspected vulnerabilities privately to the repository owner. Include the affected version, impact, and reproduction details.

Scope the release automation credential to this repository. Restrict write access to `main` and `develop`, and protect the release workflows and their helper script through code review. See [repository setup](.github/SETUP.md) for the release credential and branch requirements.

Installer build jobs use read-only repository permissions and no release or platform signing secrets. The release jobs attach the resulting artifacts using their scoped GitHub Actions token. Windows installers have no Authenticode signature, and macOS packages have no Developer ID signature or notarization.
