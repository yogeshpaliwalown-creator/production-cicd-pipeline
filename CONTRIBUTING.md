# Contributing

Contributions should preserve the fail-closed deployment behavior and remain
independent of any particular organization's infrastructure.

Before submitting a change:

1. Run `npm ci` and `npm test`.
2. Run `bash -n` on each shell script under `deploy/production/` and confirm
   each deployment script is executable in Git.
3. Validate both GitHub Actions workflow files and the example Compose
   configuration. Ubuntu CI also runs the restore drill against disposable,
   no-network PostgreSQL containers.
4. Update the README and related documentation when behavior or configuration
   changes.
5. Add or adjust focused tests for changed safety behavior.
6. Search examples and documentation for credentials, real infrastructure
   identifiers, personal data, and private logs/backups.

Never submit real secrets, hostnames, addresses, private keys, environment
files, backups, production logs, or application data. Do not test deployments
against a production host or database.

Changes to service contracts, migration handling, backups, SSH restrictions,
locking, concurrency, or rollback require explicit regression coverage and
review.
