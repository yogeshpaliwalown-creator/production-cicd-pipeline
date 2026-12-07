# Production CI/CD pipeline template

Licensed under the MIT License. See [LICENSE](LICENSE).

This archive is a reusable CI/CD template, not an application and not a
turnkey production deployment. It packages a GitHub Actions release workflow,
GHCR image publishing and digest checks, and a locked SSH deployment adapter
for Docker Compose. The included VPS adapter intentionally targets an
application with `backend`, `frontend`, and PostgreSQL `db` services; its
database migration integration is an optional Prisma adapter.

Review the entire package and adapt it to your app and infrastructure before
configuring production secrets. The shipped workflow expects you to add your
application's source, Dockerfiles, and application-specific CI tests. No
compatibility beyond the included static examples and tests is implied.

## What it does

- Runs the template regression suite across supported Node.js versions and
  validates the example Compose file on Ubuntu.
- Checks deployment-script syntax and executable modes, exercises path and
  symlink rejection, and restores a generated PostgreSQL backup in disposable
  no-network test containers before any release job can run.
- When `APPLICATION_RELEASE_ENABLED=true`, builds backend and frontend images
  without publishing on pull requests and manual workflow runs.
- With that opt-in enabled, a successful push to `main` checks that
  full-commit-SHA image tags are unused, publishes both images to GHCR, and
  checks that the tags resolve to Buildx's returned immutable SHA-256 digests.
- Waits for the protected GitHub `production` Environment before using
  environment-scoped SSH secrets. SSH host keys are pinned; runtime host-key
  discovery and disabled host-key checks are not used.
- Sends only a commit SHA, two image digests, and the Actions run number
  through the restricted SSH command. The VPS takes an exclusive `flock`,
  rejects stale run numbers, validates the Compose contract, and verifies the
  pulled image digests and revision labels.
- For the optional PostgreSQL/Prisma adapter, checks the reviewed migration
  allowlist, takes and verifies a custom-format database backup, runs
  `prisma migrate deploy`, and verifies migration status afterward.
- Replaces backend first and frontend second, verifies container health and
  image identity, checks configured URLs, and confirms the database container
  was not replaced.
- Attempts an application-only rollback on failed post-change checks. It does
  not restore or reverse the database.

## Deployment architecture

```text
pull request / main push
        |
        +--> Node matrix + Compose validation + Ubuntu deployment-safety checks
        |
        +--> release disabled: validation only (safe template default)
        |
        +--> opt-in build: pull request/manual image build
        |
        +--> opt-in main push: GHCR tag preflight -> publish backend + frontend
                                  |             |
                                  +-- digests --+
                                      |
                           protected production Environment
                                      |
                    pinned SSH -> forced command -> VPS deploy lock
                                      |
            preflight -> backup/verify -> migrations -> backend -> frontend
                                      |
                health/digest/database identity -> app-only rollback on failure
```

The host runs Docker Compose but does not build images or fetch source code.
The deployment Compose file already on the host is composed with a temporary
override containing only the two immutable application image references. The
database service and persistent volume are checked but never included in
`compose up` or rollback operations.

## Before adapting the template

The current deployment adapter is **not service-name agnostic**. Its safety
checks expect Compose services named `backend`, `frontend`, and `db`; a
PostgreSQL 16 image with a persistent data volume; a backend with a Docker
health check; a frontend with one loopback-only published port; and (when
enabled) Prisma migrations in the backend image. The defaults and service
contract are spelled out in [the architecture notes](docs/architecture.md).
Change the validator and its tests together if your topology differs.

### Application-specific integration points

1. Provide `backend/Dockerfile` and `frontend/Dockerfile` and the matching build
   contexts, or update each `context` and `file` in
   [the release workflow](.github/workflows/ci-cd.yml).
2. Add your backend and frontend unit, integration, and end-to-end checks to
   `pipeline-tests` or to new required jobs. Make the publishing and deploy
   jobs depend on those jobs. The included tests validate the pipeline; they
   are not tests of your application.
3. Use OCI label `org.opencontainers.image.revision` with the full Git SHA in
   both built images. GHCR publishing sets this label automatically.
4. Make service health checks, ports, and health URLs agree with the Compose
   example and the values in `/etc/application-deploy.conf`.
5. To use the Prisma adapter, include `validateProductionMigrationStatus.js`,
   `productionMigrationPolicy.js`, and a reviewed
   `prisma/production-approved-migrations.txt` in the backend image at
   `/app/scripts/` and `/app/prisma/`. Set the Prisma schema path and
   migration command in the deployment script if they differ.
6. If you do not use PostgreSQL/Prisma, disable/remove those stages only after
   replacing them with equivalent application-appropriate backup and
   migration controls. Do not silently skip database safety gates.

## Prerequisites

For adapting and testing:

- GitHub Actions enabled, permission to configure a protected Environment,
  and permission to publish packages.
- Docker Engine, Docker Compose v2, and Buildx for local validation. The Ubuntu
  workflow uses disposable containers for its PostgreSQL backup/restore drill.
- Node.js 22.16+, 24.x, or 26.x and npm for the included tests; Bash for shell checks.
- Application source and Docker build contexts that you have independently
  tested.

For the included VPS adapter:

- A Linux host with Docker Engine and the Compose plugin, Bash, Python 3,
  `flock`, `curl`, `sha256sum`, `realpath`, `stat`, `install`, `od`, and `tr`.
- OpenSSH server with a dedicated deployment account, key-only access, forced
  command support, and a narrowly scoped `sudo` rule.
- A root-owned, protected Compose project directory and separate host-only
  application environment files.
- Persistent database storage and enough separate, protected storage for
  verified backups. Arrange encrypted off-host backup replication separately.
- For this adapter, PostgreSQL 16 tools and image; Prisma CLI and migration
  files in the backend image if migrations are enabled.

These are implementation requirements, not a claim that a particular Linux
distribution or application has been tested by this archive.

## GitHub Actions configuration

Copy this directory into your application repository, then customize the
workflow contexts, tests, service contract, and production settings. The
workflow defaults to pull requests and pushes on `main`; change the branch
filters and every `refs/heads/main` condition if your protected release branch
differs. Protect that branch with required reviews and status checks.

Create a GitHub Environment named `production`. Require designated reviewers,
enable prevention of self-review, restrict allowed deployment branches to
your protected release branch, and store the SSH values below on that
Environment (not as broad repository secrets). The workflow's
`PRODUCTION_ENVIRONMENT_READY=true` variable is only an acknowledgement; it
does not replace GitHub's review gate.

The repository variable `APPLICATION_RELEASE_ENABLED` defaults to unset, so
the template runs validation without building or publishing application
images or requesting deployment. Set it to `true` only after adding and
testing the application Dockerfiles/build contexts, configuring GHCR, and
completing the host and Environment setup below.

### Required GitHub secrets and variables

| Name | Type | Required | Purpose | Example | Location |
| --- | --- | --- | --- | --- | --- |
| `APPLICATION_RELEASE_ENABLED` | Variable | No; defaults to disabled | Opts into application image builds and main-branch publish/deploy jobs after application integration is complete. | `true` | Repository variable |
| `PRODUCTION_SSH_HOST` | Secret | Yes | DNS hostname or address used by the deployment SSH client. | `vps.example.net` | `production` Environment secret |
| `PRODUCTION_SSH_PORT` | Secret | Yes | SSH TCP port. | `22` | `production` Environment secret |
| `PRODUCTION_SSH_USER` | Secret | Yes | Dedicated restricted deployment account. | `deploy-user` | `production` Environment secret |
| `PRODUCTION_SSH_PRIVATE_KEY` | Secret | Yes | Dedicated unencrypted private key for noninteractive SSH. Never use a personal key. | `PRIVATE_KEY_CONTENTS_FROM_YOUR_KEY_GENERATOR` | `production` Environment secret |
| `PRODUCTION_SSH_KNOWN_HOSTS` | Secret | Yes | Host key line obtained and verified through a trusted channel. For non-default ports use `[host]:port`. | `<HOSTNAME> <KEY_TYPE> <BASE64_HOST_KEY_FROM_VERIFIED_SOURCE>` | `production` Environment secret |
| `GITHUB_TOKEN` | Secret (automatic) | Yes | Workflow-scoped token used to publish and inspect this repository's GHCR packages. No manually created token is needed. | `${{ secrets.GITHUB_TOKEN }}` | Provided automatically by GitHub Actions; grant `packages: write` only to publish jobs |
| `PRODUCTION_ENVIRONMENT_READY` | Variable | Yes | Fail-closed acknowledgement that Environment reviewers and branch restrictions have been configured. Must equal `true`. | `true` | `production` Environment variable |

The private-key and known-host examples above are format descriptions only;
never paste these example values as working credentials. Obtain a real host
key out of band and verify it before storing it.

The workflow derives the owner/repository image prefix from
`${{ github.repository }}` and lowercases it; no project-specific repository
name is configured in the archive. GHCR tags use the full commit SHA. GHCR
publishing uses the automatic token with narrow job-level permissions.
Pre-create or otherwise ensure the packages exist as required by your GHCR
permissions: the tag checker fails closed on an unknown/inaccessible package
and treats only `MANIFEST_UNKNOWN` as an unused tag.

If GHCR packages are private, separately configure least-privilege
`read:packages` access for the VPS Docker client. This template does not
transfer the Actions token to the VPS. Do not place the VPS pull credential
in the repository, workflow arguments, application environment, or deployment
configuration file.

## GHCR, image tags, and digests

The workflow publishes:

- `ghcr.io/<owner>/<repository>-backend:<full-commit-sha>`
- `ghcr.io/<owner>/<repository>-frontend:<full-commit-sha>`

The GHCR helper uses the registry API with authenticated requests, rejects
existing SHA tags, and distinguishes missing manifests from missing packages,
authorization failures, rate limits, network errors, and unexpected
responses. After publication it compares the tag's registry digest to the
digest returned by Buildx. The VPS pulls only `image@sha256:...`, then checks
the image's registry digest and OCI revision label before migration or
container replacement.

Inspect and configure package visibility and VPS read access in GHCR. Do not
use a mutable tag such as `latest` as a deployment reference.

## Preparing the Linux VPS

Perform these steps as a planned change with an administrator. They prepare
the host only; they do not execute a deployment.

1. Install and configure Docker Engine/Compose and OpenSSH using your
   distribution's supported packages and hardening guidance.
2. Create the application root `/opt/application` and its `backend`
   subdirectory as canonical root-owned directories. Place the customized
   `docker-compose.prod.yml`, root `.env`, and `backend/.env` there. The
   deploy script rejects symlinks, unsafe ownership, or writable paths.
3. Install the two deployment scripts:

   ```sh
   sudo install -d -o root -g root -m 0755 /usr/local/sbin
   sudo install -o root -g root -m 0755 deploy/production/deploy /usr/local/sbin/application-deploy
   sudo install -o root -g root -m 0755 deploy/production/deploy-ssh /usr/local/sbin/application-deploy-ssh
   ```

4. Create root-owned configuration and private state directories. The script
   creates its state/log/backup leaves as mode `0700`; prepare the parent paths
   with safe ownership and permissions.
5. Create a non-root account (use your own chosen name), grant access only to
   one dedicated public key with a forced command and forwarding/PTY disabled,
   and add a sudoers rule that allows only the deployment wrapper. Do not add
   the account to the unrestricted `docker` group. Test the rule with
   `visudo -c` and an SSH connection test before enabling releases.
6. Generate a dedicated Ed25519 key on a trusted operator workstation.
   Install only its public key on the VPS. Verify the VPS host key through a
   trusted channel and configure its exact `known_hosts` line in GitHub.
7. Configure private GHCR pull access for the effective Docker user when
   required. Test read-only access to the exact digest references before
   enabling deployment.
8. Configure protected storage, database backup monitoring, off-host copies,
   and a recovery runbook. Test restore to an isolated database, never to the
   production database.

### Deployment configuration on the VPS

Install the example as `/etc/application-deploy.conf`, owned by `root:root`
with mode `0600`. Replace the safe placeholders and ensure the URLs resolve to
the correct application on the host. This file must contain only non-secret
settings; it is sourced as shell code, so it must be written and reviewed by
an administrator.

| Name | Type | Required | Purpose | Example | Location |
| --- | --- | --- | --- | --- | --- |
| `GHCR_IMAGE_PREFIX` | VPS config | Yes | Lowercase GHCR owner/repository prefix; workflow appends `-backend` and `-frontend`. | `ghcr.io/owner/repository` | `/etc/application-deploy.conf` |
| `DEPLOY_DIR` | VPS config | No | Directory containing the production Compose file, root `.env`, and `backend/.env`; defaults to `/opt/application`. | `/opt/application` | `/etc/application-deploy.conf` |
| `STATE_DIR` | VPS config | No | Root-owned private state/log directory; its parent must exist and pass the ownership/permission check. Defaults to `/var/lib/application-deploy`. | `/var/lib/application-deploy` | `/etc/application-deploy.conf` |
| `COMPOSE_PROJECT` | VPS config | No | Compose project name; defaults to `application`. Lowercase letters, digits, `_`, `-`; first character must be a letter or digit. | `application` | `/etc/application-deploy.conf` |
| `BACKUP_DIR` | VPS config | Yes | Dedicated private location for database archives and metadata. Must be absolute. | `/var/backups/application/postgres` | `/etc/application-deploy.conf` |
| `BACKUP_RETENTION_DAYS` | VPS config | No | Retention age, limited to 30–365 days; defaults to `30`. Pruning only removes verified archives with valid metadata. | `30` | `/etc/application-deploy.conf` |
| `FRONTEND_URL` | VPS config | Yes | Host-reachable URL probed after release and during app rollback. | `http://127.0.0.1:8080/` | `/etc/application-deploy.conf` |
| `BACKEND_HEALTH_URL` | VPS config | Yes | Host-reachable backend health URL probed after release and during app rollback. | `http://127.0.0.1:8080/api/health` | `/etc/application-deploy.conf` |
| `FRONTEND_BIND_ADDRESS` | VPS config | No | Must remain the IPv4 loopback bind address for the single published frontend port; defaults to `127.0.0.1`. | `127.0.0.1` | `/etc/application-deploy.conf` |
| `FRONTEND_PORT` | VPS config | No | Host-side frontend port; defaults to `8080`. | `8080` | `/etc/application-deploy.conf` |
| `FRONTEND_TARGET_PORT` | VPS config | No | Container frontend port; defaults to `8080`. | `8080` | `/etc/application-deploy.conf` |

`/opt/application/.env` is used by Compose for interpolation and must be a
root-owned `0600`/`0640` file. For the example compose file it contains
`POSTGRES_DB`, `POSTGRES_USER`, and `POSTGRES_PASSWORD`. Keep the backend
application's runtime environment in `/opt/application/backend/.env`, also
root-owned and protected. Start from the placeholder-only
[root environment example](examples/.env.example) and
[backend environment example](backend/.env.example). Never copy production
environment files into this archive.

| Name | Type | Required | Purpose | Example | Location |
| --- | --- | --- | --- | --- | --- |
| `POSTGRES_DB` | VPS environment value | Yes | Database name used by the PostgreSQL container and health check. | `APP_DATABASE` | `/opt/application/.env` |
| `POSTGRES_USER` | VPS environment value | Yes | Database role used by the PostgreSQL container and health check. | `APP_USER` | `/opt/application/.env` |
| `POSTGRES_PASSWORD` | VPS secret value | Yes | PostgreSQL initial/runtime password; use a unique random value. | `REPLACE_WITH_A_UNIQUE_STRONG_VALUE` | `/opt/application/.env` |
| `DATABASE_URL` | Application environment value | Required by the optional Prisma adapter | Backend database connection; adapt it to your app/driver and network. | `postgresql://APP_USER:REPLACE_ME@db:5432/APP_DATABASE?schema=public` | `/opt/application/backend/.env` |

## Docker Compose and application configuration

[The example Compose file](examples/docker-compose.prod.yml) documents the
expected service contract. It requires three services:

- `db`: PostgreSQL 16 and persistent storage.
- `backend`: digest-pinned GHCR image, no published host port, a health check,
  and dependency on a healthy database.
- `frontend`: digest-pinned GHCR image, a health check, and one host-published
  port bound only to the configured loopback address.

The host deploy script validates these safety properties and only recreates
`backend` and `frontend`. If your services, database version, volume target,
ports, or Compose project differ, update the deployment validator and
regression tests rather than weakening checks without replacement.

For production, pin base images (including PostgreSQL) to reviewed digests and
update them through a tested change. The supplied Compose example uses a
versioned PostgreSQL tag to remain readable; it is not itself a production
image pin. The backend health check example assumes a Node runtime and `/health`
route. Replace it for your application. Build inputs and runtimes are
application-specific and must be independently tested.

## Backups and migration validation

The included adapter is PostgreSQL custom-format backup + Prisma migration:

1. Before running migrations, it records the current database container ID,
   checks PostgreSQL readiness, and validates Prisma's migration status
   against the exact release image.
2. It creates a non-empty custom-format `pg_dump`, verifies it with
   `pg_restore --list`, calculates SHA-256, records timestamp/revision/size/
   checksum metadata, and only then proceeds.
3. It prunes only old archives with correct ownership, permissions, metadata,
   and matching checksums. Legacy archives without metadata are retained for
   manual review.
4. It runs only `prisma migrate deploy`, then verifies the migration status is
   up to date. Pending IDs must be in the migration approval manifest and each
   approved SQL file must match its recorded SHA-256.
5. It never uses migration reset/push or database restore as automatic recovery.

The approval manifest format is one line per migration:

```text
<14-digit_timestamp_migration_name> <64-character-lowercase-SHA-256>
```

Calculate each checksum from the normalized SQL file contents after review.
Commit the manifest with the reviewed migration. An empty manifest blocks all
pending migrations. Do not approve a migration merely to make deployment pass.
The app's own database compatibility, lock duration, backfill behavior, and
rollback strategy need human review.

The backup verification utility [verify-postgres-backup](deploy/production/verify-postgres-backup)
starts a disposable PostgreSQL container with no network, lists and restores a
custom-format archive into that isolated container, then removes it. It never
contacts production. The PostgreSQL client/server major versions must be
compatible; the script currently uses PostgreSQL 16 tools.

Backups stored on the same VPS are not disaster recovery. Arrange encrypted
off-host replication, access controls, retention, alerting, and restore drills
independently. Never restore over production during a drill.

## Health checks and application rollback

Compose health checks gate service readiness. The host polls a container's
health state for up to two minutes, replaces backend first, then frontend,
and verifies the running image ID, SHA revision label, and repo digest.
Configured frontend and backend URLs are also checked, and the original
database container ID must remain unchanged.

If an error occurs after application replacement starts, the exit handler
attempts to restore the previous local backend and frontend image references,
health-checks both, and repeats the URL probes. It does not roll back database
schema or restore a backup. A failed migration or incompatible schema requires
the application's separately reviewed recovery procedure. This Compose rollout
may cause a brief interruption; it is not blue/green or zero downtime.

## Running tests

From the package root:

```sh
npm ci
npm test
bash -n deploy/production/deploy
bash -n deploy/production/deploy-ssh
bash -n deploy/production/verify-postgres-backup
```

The tests cover workflow parsing, shell syntax, symlink rejection in the
deployment path guards, restricted SSH command rejection, GHCR
absence/digest decisions, migration approval/checksum validation, and
app-only rollback behavior. GitHub Actions additionally checks that all
deployment scripts are executable, resolves the example Compose configuration
with Docker Compose, and generates a temporary PostgreSQL custom-format backup
before restoring it with `verify-postgres-backup` into an isolated container
with networking disabled. No production service, credential, or database is
used. The standalone restore utility requires Docker and a PostgreSQL
custom-format archive when run locally.

On Windows without Bash, the four Bash-dependent tests (script syntax,
workflow Bash syntax, restricted SSH rejection, and rollback simulation) skip.
The symlink-path test is Linux-only and also skips on Windows. The Ubuntu
workflow runs all five tests; their results remain pending until that workflow
executes.

Before enabling release deployment, add the application-specific tests and
builds as required jobs. Exercise the exact Compose configuration on a
disposable host and verify a database backup restore into an isolated
environment.

## Troubleshooting

See [the troubleshooting guide](docs/troubleshooting.md) for common failure
messages and safe diagnostics. Deployment logs are stored under the
root-only state directory on the VPS; inspect them without copying sensitive
environment values into issues or CI logs.

## Security considerations and limitations

- Treat this as a template requiring application, repository, and host review;
  it is not a blanket production-readiness guarantee.
- The deploy script sources a root-owned shell config. Only trusted
  administrators may edit it.
- The default application path is `/opt/application`; `DEPLOY_DIR` may be
  changed, but the path and its `backend` child must remain canonical,
  root-owned, and not group/world writable. Every ancestor directory is
  checked for root ownership, canonical paths, and no group/world write access
  before Compose is used. There is no `/var/www` dependency.
- `/etc/application-deploy.conf` and `/run/lock/application-deploy.lock` are
  fixed operating-system integration paths. The deploy script also uses
  `/usr/local/sbin` only in the documented installation commands. `STATE_DIR`
  and `BACKUP_DIR` are configurable absolute paths; their existing parent
  directory chains must be canonical, root-owned, and not group/world
  writable. The configured state, log, and backup directories are
  created/restricted to mode `0700`.
- `COMPOSE_PROJECT` changes Compose's project name only. The Compose topology,
  service names, environment-file locations, database volume target, and
  Prisma schema/commands remain the documented application adapter contract;
  this does not imply support for arbitrary Compose layouts.
- Keep SSH private keys, known-host records, application env files, GHCR pull
  credentials, backups, logs, and host certificates outside this archive.
- Pin SSH host keys and action versions; protect the main branch and production
  Environment; keep Actions permissions minimal.
- The accepted SSH command is deliberately narrow; do not add arbitrary shell
  commands or unrestricted Docker access to the deploy account.
- Database backup/migration logic is optional, database-specific behavior.
  Replace it with equivalent safety controls for other storage systems.
- Test upgrades, restores, and application-specific rollback independently.
- See [SECURITY.md](SECURITY.md) for reporting and handling guidance.

## Package map

- `.github/workflows/`: CI/release and restricted SSH connectivity workflows.
- `backend/scripts/`: GHCR verification and optional Prisma migration policy.
- `backend/test/`: isolated tests for pipeline safety behavior.
- `deploy/production/`: VPS deployment, forced SSH wrapper, backup restore drill.
- `examples/`: Compose and placeholder-only environment/configuration examples.
- `docs/`: architecture, installation, and troubleshooting references.

## Licensing

This project is licensed under the MIT License. See [LICENSE](LICENSE) for the
complete license text.
