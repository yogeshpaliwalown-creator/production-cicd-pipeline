# Troubleshooting

Diagnose from the workflow summary or root-only host deployment log. Never
paste credentials, complete environment files, private keys, backup contents,
or sensitive host details into shared logs or issues.

| Symptom | Likely cause | Safe next check |
| --- | --- | --- |
| GHCR says tag exists | The release SHA has already been published; immutable tags cannot be overwritten. | Inspect the existing tag's digest and source revision; create a new source commit for a changed image. |
| GHCR returns unknown/inaccessible package | Package has not been initialized or workflow access is missing. | Verify package existence, repository linkage, and least-privilege package permissions. Do not treat unknown repository as tag absence. |
| Published tag digest differs | Registry/tag mismatch or unexpected mutation. | Stop release; inspect GHCR manifest and Buildx output without deploying. |
| Missing deployment setting | A required Environment secret/variable is absent or not available due to environment protection. | Check spelling and Environment scope in GitHub settings; do not echo secret values. |
| SSH host-key check fails | Known-host line does not match configured host/port, or host identity changed. | Reverify the host key independently and update it only after confirmation; never disable strict checking or trust an unauthenticated scan. |
| SSH exits 255 | Network, SSH daemon, user/key, or host key issue. | Confirm reachable port, account's authorized public key, forced command, and sshd logs through an administrator. Never enable broad shell access as a workaround. |
| Wrapper rejects command | SSH wrapper/Actions argument order mismatch or invalid digest/SHA/run number. | Compare the wrapper's accepted format to the deployed workflow and script version; do not widen the accepted pattern. |
| Another deployment holds lock | A deployment is active or stopped unexpectedly while holding a process lock. | Check process and logs, allow active work to finish, then use an operator-approved recovery procedure. Do not delete the lock file during an active deploy. |
| Refuses stale workflow run | A higher run number was already accepted. | Re-run the intended commit through the normal protected release workflow; do not manually lower state. |
| Compose service/persistence validation fails | The live Compose topology differs from the fixed adapter contract. | Compare service names, PostgreSQL version, persistent volume, backend exposure, frontend bind/port, and image digests. Update validator and tests intentionally. |
| No healthy container or missing health status | The image lacks a Docker health check, service failed startup, or check path is wrong. | Inspect container health details and application logs; fix the image/Compose health check before retrying. |
| Migration output is unrecognized/unapproved | Prisma output differs, a migration is not reviewed, checksum changed, or migration history is inconsistent. | Stop. Review schema/history and SQL, then add a checksum-pinned approval only after formal review. |
| Backup archive/checksum validation fails | Dump was empty, corrupt, changed, or metadata did not match. | Stop before migration. Preserve the archive for investigation and check storage health/permissions. |
| Rollback reports unavailable | Previous image not present locally or no previous image ref was captured. | Retain/fetch the previously verified image using an operator-approved method and follow the recovery runbook. Do not alter database state. |
| Application rollback fails | Previous application image fails health or URL checks. | Keep evidence, stop further releases, and recover the application manually; database restore is not automatic. |
| Database container identity changed | Compose/topology changed the DB despite this deploy targeting only application services. | Stop and investigate Compose project/network/volume state before any further operation. |

## Useful non-secret checks

- Run `npm test`, `bash -n` for the deployment scripts, and
  `docker compose config --quiet` with disposable placeholders.
- Inspect workflow job results and published image digests.
- On the VPS, check `docker compose ps`, container health state, disk capacity,
  ownership/modes of deployment directories, deployment lock holder, and
  backup metadata/checksum.
- For migration incidents, inspect Prisma status/history read-only and compare
  migration SQL checksums; never edit migration history to force a release.
- Verify a copy of a backup by restoring it into an isolated database with no
  production network route.

If a safety check fails, treat it as a stop condition and resolve the cause;
do not bypass it just to make a deployment green.
