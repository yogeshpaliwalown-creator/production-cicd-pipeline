# Security policy

## Scope and support

This is an independently adaptable CI/CD template. It is not a managed
service and does not promise support for any particular application, operating
system, database, or hosting provider.

## Reporting a vulnerability

Do not open a public issue containing exploit details, secrets, private
infrastructure identifiers, or sensitive logs. Use the private vulnerability
reporting mechanism configured by the repository that hosts your copy. If no
private reporting channel is available, contact that repository's maintainers
without attaching credentials or production data.

## Security expectations

- Keep all credentials and runtime environment files outside source control.
- Require review for production deployment and protect the release branch.
- Use a dedicated SSH key and forced-command account with strict host-key
  checking and minimal privileges.
- Review action pins, image digests, Docker build contexts, migration SQL, and
  backup retention before use.
- Keep verified backups off-host and test restores in isolation.
- Review logs for accidental disclosure before sharing them.

Security findings and fixes should be tested without connecting to production
systems or accessing third-party infrastructure.
