# Changelog

## 1.0.0

- Extracted a generic GitHub Actions, GHCR, SSH, Docker Compose, and
  PostgreSQL/Prisma deployment template.
- Replaced application-specific values and migration approvals with safe
  placeholders and a per-project checksum approval format.
- Retained deployment serialization, stale-release rejection, immutable image
  verification, backup integrity checks, health gates, and application-only
  rollback.
- Enforced LF line endings, added portable test discovery, clarified host path
  configuration, validated configurable path ancestor chains, and applied the
  MIT License.
- Added Ubuntu CI checks for deployment executable modes, symlink rejection,
  Docker Compose configuration, and a disposable PostgreSQL backup/restore
  drill.
- Made application image builds and release jobs opt-in through the
  `APPLICATION_RELEASE_ENABLED` repository variable.
- Reduced the GHCR tag-preflight job to package read permission; package write
  access is limited to image-publishing jobs.
- Added a fail-closed check of production Environment reviewers,
  self-review prevention, and protected-branch restrictions before exposing
  SSH secrets.
- Moved the deployment lock into the private state directory and added
  symlink rejection.
- Aligned the restricted SSH connectivity check with the wrapper's rejection
  message and require exactly four deployment arguments.
- Bounded deployment run numbers to prevent Bash arithmetic overflow in stale
  release ordering.
- Corrected the personal MIT copyright attribution and aligned package metadata
  with the repository name and URL.
- Explicitly set the Compose project directory during CI validation so the
  example backend environment file resolves from the repository root.
