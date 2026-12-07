# Architecture and safety boundaries

## Release lifecycle

The workflow runs template tests on pull requests and pushes, plus an Ubuntu
deployment-safety job that checks executable modes and restores a generated
backup into disposable PostgreSQL containers with networking disabled. Every
build, publish, and deploy stage depends on these checks. Before any SSH
secrets are exposed, the workflow verifies the production Environment has
required reviewers, prevents self-review, and restricts deployment to
protected branches. The repository variable `APPLICATION_RELEASE_ENABLED`
defaults to unset; until it is set to
`true`, the workflow validates the template without building, publishing, or
deploying application images. Once enabled, pull requests and manually
dispatched runs may build images but cannot publish or deploy.
Only a push to `main` can run the tag preflight, publish the backend/frontend
images, and request deployment. The `production` GitHub Environment provides
the review gate before its SSH secrets are available.

Image tags are the full source commit SHA. Before pushing, an authenticated
GHCR API check refuses any existing tag. After pushing, the workflow confirms
the tag resolves to the digest returned by Buildx. The VPS uses digests, not
mutable tags, and checks the OCI revision label.

## Host-side state machine

1. Validate command arguments, ownership, permissions, root-owned config,
   required environment files, and deployment directories.
2. Acquire an exclusive host lock and reject older or conflicting Actions run
   numbers.
3. Validate the existing Compose services, persistence and host-port exposure.
4. Record the current image references and database container identity.
5. Pull the requested immutable application images and verify digest/revision.
6. For PostgreSQL/Prisma, validate pending migrations against the approved
   checksum manifest, create and verify a backup, then apply migrations.
7. Recreate only backend and frontend, sequentially, wait for health, verify
   the running image identity, check URLs, and confirm the DB container ID.
8. On a failure after application changes started, attempt an app-only rollback
   using the captured previous image references.

State files and logs live below the configurable `STATE_DIR`, defaulting to
`/var/lib/application-deploy`, intended to be root-owned and mode `0700`.
`DEPLOY_DIR` defaults to `/opt/application`; there is no `/var/www` requirement.
The config location `/etc/application-deploy.conf` is fixed for this Linux
adapter. The deployment lock is created under the root-owned, mode-0700
`STATE_DIR`, avoiding a shared system lock directory. Backup and state paths
are configurable absolute paths whose existing parent directory chains are
checked for canonical paths, root ownership, and non-writable permissions
before use.
Deployment and backups must be monitored and replicated off-host by the
operator.

## Fixed reference contract

The current verifier deliberately requires:

- Compose services `backend`, `frontend`, and `db`.
- A PostgreSQL 16 database image, no DB build, and a persistent mount targeting
  `/var/lib/postgresql/data`.
- No host-published backend port.
- Exactly one frontend host-published port, bound to the configured loopback
  address and host/container ports.
- Health checks on the two application containers and on the database.
- GHCR digest-pinned backend and frontend images matching the release digest.

These are reference-adapter assumptions, not universal Docker requirements.
Changing them requires updating deployment code, the example Compose file, and
tests as one reviewed change.

## Database adapter boundary

The supplied migration adapter uses Prisma's `migrate status` parser, a
checksum-pinned reviewed migration manifest, and `prisma migrate deploy`.
PostgreSQL archives use custom format and are checked with `pg_restore --list`
and SHA-256. The restore drill uses an isolated no-network PostgreSQL
container. None of these operations provide a generic database abstraction.

Automatic application rollback does not revert migrations or restore data.
Database recovery remains an operator decision backed by a separately tested
runbook.

## Concurrency layers

- GitHub concurrency keeps production deploy jobs serialized without
  cancelling an in-progress deployment.
- The VPS `flock` lock excludes independent Actions runs or manual invocations.
- The persisted Actions run number prevents an older queued request from
  replacing a newer accepted release.
- Prisma's own migration locking remains enabled.

## Trust boundaries

GitHub Actions receives SSH credentials only after Environment approval.
The remote account has a forced command; the wrapper accepts only a commit SHA,
two SHA-256 image digests, and a numeric run number. `sudo` executes the
root-owned deploy script. Root-owned config is sourced and therefore must never
be writable by the deployment account.

The VPS image pull credentials are separate from the workflow token. Compose
environment files, database credentials, backups, and logs remain on the VPS
and are excluded from this package.
