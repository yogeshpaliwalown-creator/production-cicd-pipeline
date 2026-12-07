# Installation checklist

This checklist is a template for an administrator. Replace paths, account
names, package permissions, and application values before use. Do not run
these steps blindly on an existing production host.

## 1. Integrate with an application repository

1. Copy the package into the app repository without copying an existing `.env`,
   backup, log, private key, or production Compose configuration.
2. Provide the expected backend/frontend source and Dockerfiles, then update
   build contexts and Dockerfile paths in `.github/workflows/ci-cd.yml`.
3. Add application-specific tests to required CI jobs. Ensure every publish
   and deployment job depends on all required tests.
4. Configure backend health checks and the optional Prisma approval manifest.
5. Validate the example Compose configuration against the host topology and
   update the application-specific validators and tests if required.
6. Review Actions pins and configure protected-branch and Environment rules.

## 2. Prepare GitHub

1. Protect the release branch with pull-request review and required CI checks.
2. Leave repository variable `APPLICATION_RELEASE_ENABLED` unset until the
   application Dockerfiles/build contexts, GHCR packages, host, and production
   Environment are configured and tested.
3. Create the `production` Environment; require deployment reviewers, prevent
   self-review, and restrict allowed branches.
4. Add the five `PRODUCTION_SSH_*` Environment secrets from the root README.
5. Verify the workflow's Environment API check passes with the required
   reviewer rule, self-review prevention, and protected-branch policy. Also
   protect `main` with the required reviews and status checks.
6. Verify the workflow's `GITHUB_TOKEN` permissions are limited to read-only
   source and Environment metadata except GHCR publishing jobs.
7. Ensure GHCR package permissions permit the workflow to publish and the
   VPS to pull exact immutable digests.
8. Set repository variable `APPLICATION_RELEASE_ENABLED=true` only after
   reviewing and testing the application-specific build, image, SSH, host, and
   database settings.

## 3. Prepare the host

Install Docker Engine/Compose, OpenSSH, and the script dependencies using
trusted distribution documentation. By default create `/opt/application` and
`/opt/application/backend` as root-owned, non-writable directories. A different
application root can be selected with `DEPLOY_DIR`; it must still pass the
same checks. Install the customized Compose file and create protected
root-owned `.env` files.

Install deployment scripts:

```sh
sudo install -d -o root -g root -m 0755 /usr/local/sbin
sudo install -o root -g root -m 0755 deploy/production/deploy /usr/local/sbin/application-deploy
sudo install -o root -g root -m 0755 deploy/production/deploy-ssh /usr/local/sbin/application-deploy-ssh
sudo install -d -o root -g root -m 0755 /etc
sudo install -o root -g root -m 0600 examples/vps-deploy.conf.example /etc/application-deploy.conf
sudoedit /etc/application-deploy.conf
```

Replace the placeholder config values and verify ownership/mode. Prepare
root-owned parent directories for `STATE_DIR` and `BACKUP_DIR`; the defaults
are `/var/lib/application-deploy` and `/var/backups/application/postgres`.
Both paths are configurable absolute paths, but their existing parents must
have root-owned, canonical ancestor chains with no group/world-writable
directories. Confirm the configured backup volume is private and has
sufficient free space. The deploy script creates missing state/log/backup
leaves as mode `0700` and stores its lock under the private state directory.
`/etc/application-deploy.conf` remains a fixed Linux OS integration path;
there is no `/var/www` dependency.

Create a dedicated account with a usable restricted shell, then set its
`authorized_keys` entry to force the wrapper and disable forwarding and
interactive access. Replace both angle-bracket placeholders; do not include
them literally:

```text
command="/usr/local/sbin/application-deploy-ssh",no-port-forwarding,no-agent-forwarding,no-X11-forwarding,no-pty <PUBLIC_KEY_LINE>
```

Grant only the deployment executable through sudoers, replacing the account
placeholder:

```text
<DEPLOY_USER> ALL=(root) NOPASSWD: /usr/local/sbin/application-deploy *
```

Validate the file with `visudo -c`. Avoid unrestricted Docker group access.
Check the host's actual sshd and sudo behavior; the command wrapper validates
arguments, but host policy is also part of the security boundary.

## 4. Test without a release

- Verify the exact SSH host key through an independent trusted channel.
- Run the manual SSH check workflow; it should authenticate and receive the
  expected forced-wrapper rejection for a non-deployment command.
- Check GHCR read access using the effective VPS Docker identity.
- Resolve Compose configuration with disposable placeholder settings.
- Restore a representative backup into a separate isolated PostgreSQL instance.
- Confirm only the intended application services are changed by an operator-led
  dry-run review; do not perform an unreviewed deployment to validate setup.

The package does not configure external backup replication, monitoring, DNS,
TLS, host firewalling, or environment protection settings.
