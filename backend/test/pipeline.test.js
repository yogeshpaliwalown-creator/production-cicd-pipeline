import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmod, lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { parse as parseYaml } from "yaml";
import {
  parseApprovedMigrationManifest,
  validateProductionMigrationStatus,
} from "../scripts/productionMigrationPolicy.js";
import { verifyTagAbsent, verifyTagDigest } from "../scripts/ghcrTagPolicy.js";
import { validateProductionEnvironment } from "../scripts/verifyProductionEnvironment.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const BASH_AVAILABLE = spawnSync("bash", ["--version"], { stdio: "ignore" }).status === 0;
const SSH_REJECTION_MESSAGE =
  "Rejected SSH command; only a CI-generated SHA and two immutable image digests are accepted.";

function extractBashFunction(source, functionName) {
  const start = source.indexOf(`${functionName}() {`);
  assert.notEqual(start, -1, `Could not locate ${functionName}`);
  const end = source.indexOf("\n}\n", start);
  assert.notEqual(end, -1, `Could not locate the end of ${functionName}`);
  return source.slice(start, end + 2);
}

test("workflow YAML parses and gates deployment on successful release jobs", async () => {
  const workflow = parseYaml(await readFile(path.join(ROOT, ".github/workflows/ci-cd.yml"), "utf8"));
  const sshWorkflow = parseYaml(await readFile(path.join(ROOT, ".github/workflows/ssh-connection-test.yml"), "utf8"));
  const sshWrapper = await readFile(path.join(ROOT, "deploy/production/deploy-ssh"), "utf8");
  const compose = parseYaml(await readFile(path.join(ROOT, "examples/docker-compose.prod.yml"), "utf8"));
  const packageJson = JSON.parse(await readFile(path.join(ROOT, "package.json"), "utf8"));
  const backupVerifier = await readFile(path.join(ROOT, "deploy/production/verify-postgres-backup"), "utf8");
  const safetyJob = workflow.jobs["deployment-safety"];
  const requiredSafetyJobs = [
    "pipeline-tests",
    "deployment-safety",
  ];
  assert.equal(workflow.jobs["deploy-production"].environment, "production");
  assert.deepEqual(workflow.jobs["deploy-production"].permissions, {
    actions: "read",
    contents: "read",
  });
  assert.equal(
    workflow.jobs["deploy-production"].steps[0].uses,
    "actions/checkout@08c6903cd8c0fde910a37f88322edcfb5dd907a8",
  );
  assert.equal(workflow.jobs["deploy-production"].steps[0].with["persist-credentials"], false);
  assert.match(workflow.jobs["deploy-production"].steps[1].run, /verifyProductionEnvironment\.js/);
  assert.match(workflow.jobs["deploy-production"].steps[1].run, /Authorization: Bearer \$GITHUB_TOKEN/);
  assert.deepEqual(Object.keys(workflow.jobs["deploy-production"].steps[1].env).sort(), [
    "GITHUB_REPOSITORY",
    "GITHUB_TOKEN",
  ]);
  assert.deepEqual(sshWorkflow.jobs["test-ssh"].permissions, {
    actions: "read",
    contents: "read",
  });
  assert.equal(
    sshWorkflow.jobs["test-ssh"].steps[0].uses,
    "actions/checkout@08c6903cd8c0fde910a37f88322edcfb5dd907a8",
  );
  assert.equal(sshWorkflow.jobs["test-ssh"].steps[0].with["persist-credentials"], false);
  assert.match(sshWorkflow.jobs["test-ssh"].steps[1].run, /verifyProductionEnvironment\.js/);
  assert.deepEqual(Object.keys(sshWorkflow.jobs["test-ssh"].steps[1].env).sort(), [
    "GITHUB_REPOSITORY",
    "GITHUB_TOKEN",
  ]);
  assert.equal(workflow.jobs["deploy-production"].concurrency["cancel-in-progress"], false);
  for (const jobName of ["check-image-tags", "publish-backend", "publish-frontend", "deploy-production"]) {
    for (const dependency of requiredSafetyJobs) {
      assert.ok(workflow.jobs[jobName].needs.includes(dependency), `${jobName} must depend on ${dependency}`);
    }
    assert.match(workflow.jobs[jobName].if, /APPLICATION_RELEASE_ENABLED/);
  }
  assert.ok(workflow.jobs["publish-backend"].needs.includes("check-image-tags"));
  assert.ok(workflow.jobs["publish-frontend"].needs.includes("check-image-tags"));
  for (const jobName of [
    "pipeline-tests",
    "deployment-safety",
    "check-image-tags",
    "publish-backend",
    "publish-frontend",
    "deploy-production",
  ]) {
    assert.ok(
      workflow.jobs["production-release-gate"].needs.includes(jobName),
      `production-release-gate must check ${jobName}`,
    );
  }
  assert.deepEqual(workflow.jobs["pipeline-tests"].strategy.matrix["node-version"], ["22.16.0", "24", "26"]);
  assert.equal(safetyJob["runs-on"], "ubuntu-latest");
  assert.match(safetyJob.steps[1].run, /test -x/);
  assert.match(safetyJob.steps[2].run, /--network none/);
  assert.match(safetyJob.steps[2].run, /verify-postgres-backup/);
  assert.match(safetyJob.steps[2].run, /SELECT value FROM restore_check/);
  assert.match(safetyJob.steps[2].run, /pg_restore[\s\S]*-U postgres/);
  assert.match(safetyJob.steps[2].run, /trap cleanup EXIT/);
  assert.match(safetyJob.steps[2].run, /docker rm --force "\$container"/);
  assert.match(
    backupVerifier,
    /docker exec "\$container" pg_restore \\\n  --exit-on-error \\\n  --no-owner \\\n  --no-acl \\\n  -U postgres \\\n  --dbname=restore_drill/,
  );
  const composeStep = workflow.jobs["pipeline-tests"].steps.find(
    (step) => step.name === "Validate example Compose configuration",
  );
  assert.ok(composeStep);
  assert.match(composeStep.run, /--project-directory "\$PWD"/);
  assert.match(composeStep.run, /docker compose/);
  assert.match(workflow.jobs["build-backend"].if, /APPLICATION_RELEASE_ENABLED/);
  assert.match(workflow.jobs["build-frontend"].if, /APPLICATION_RELEASE_ENABLED/);
  assert.equal(workflow.jobs["check-image-tags"].permissions.packages, "read");
  assert.equal(workflow.jobs["publish-backend"].permissions.packages, "write");
  assert.match(workflow.jobs["deploy-production"].steps[2].run, /\[0-9\]\{0,17\}/);
  assert.equal(packageJson.scripts.test, "node backend/test/run.js");
  assert.equal(packageJson.name, "production-cicd-pipeline");
  assert.equal(packageJson.author, "Yogesh Paliwal");
  assert.equal(packageJson.license, "MIT");
  assert.equal(packageJson.repository.url, "https://github.com/yogeshpaliwalown-creator/production-cicd-pipeline.git");
  assert.equal(packageJson.engines.node, "^22.16.0 || ^24.0.0 || ^26.0.0");
  assert.match(workflow.jobs["deploy-production"].steps[3].run, /StrictHostKeyChecking=yes/);
  assert.equal(sshWorkflow.jobs["test-ssh"].environment, "production");
  assert.match(sshWorkflow.jobs["test-ssh"].steps[2].run, /StrictHostKeyChecking=yes/);
  assert.ok(sshWrapper.includes(`echo "${SSH_REJECTION_MESSAGE}"`));
  assert.ok(
    sshWorkflow.jobs["test-ssh"].steps[2].run.includes(`grep -Fq '${SSH_REJECTION_MESSAGE}'`),
    "SSH connectivity check must match the forced-command rejection message",
  );
  assert.deepEqual(Object.keys(compose.services).sort(), ["backend", "db", "frontend"]);
  assert.equal(compose.services.backend.ports, undefined);
  assert.match(compose.services.frontend.ports[0], /127\.0\.0\.1/);
  assert.match(compose.services.db.volumes[0], /\/var\/lib\/postgresql\/data/);
});

test("deployment shell scripts pass bash syntax checks", { skip: !BASH_AVAILABLE }, async () => {
  const paths = [
    "deploy/production/deploy",
    "deploy/production/deploy-ssh",
    "deploy/production/verify-postgres-backup",
  ];
  for (const relativePath of paths) {
    const result = spawnSync("bash", ["-n", path.join(ROOT, relativePath)], { encoding: "utf8" });
    assert.equal(result.status, 0, `${relativePath}: ${result.stderr}`);
  }
});

test("deployment rejects surplus positional arguments", { skip: !BASH_AVAILABLE }, async () => {
  const result = spawnSync(
    "bash",
    [
      path.join(ROOT, "deploy/production/deploy"),
      "a".repeat(40),
      `sha256:${"0".repeat(64)}`,
      `sha256:${"1".repeat(64)}`,
      "1",
      "unexpected",
    ],
    { encoding: "utf8" },
  );
  assert.equal(result.status, 64);
  assert.match(result.stderr, /Usage: application-deploy/);
});

test("deployment path guards reject symlinked files and directories", {
  skip: process.platform !== "linux" || !BASH_AVAILABLE,
}, async () => {
  const script = await readFile(path.join(ROOT, "deploy/production/deploy"), "utf8");
  const definitionEnd = script.indexOf("\nif (( EUID != 0 )); then");
  assert.notEqual(definitionEnd, -1, "Could not locate deployment path-guard definitions");
  const definitions = script.slice(0, definitionEnd);
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "deploy-path-guard-"));
  try {
    const targetDirectory = path.join(tempDir, "target");
    const targetFile = path.join(tempDir, "target.txt");
    const directoryLink = path.join(tempDir, "directory-link");
    const fileLink = path.join(tempDir, "file-link");
    await mkdir(targetDirectory);
    await writeFile(targetFile, "test-only");
    await symlink(targetDirectory, directoryLink, "dir");
    await symlink(targetFile, fileLink, "file");

    const runGuard = (guard, candidate) => spawnSync(
      "bash",
      [
        "-c",
        `${definitions}\n${guard} "$PATH_GUARD_CANDIDATE" safe`,
        "path-guard-test",
        "a".repeat(40),
        `sha256:${"0".repeat(64)}`,
        `sha256:${"1".repeat(64)}`,
        "1",
      ],
      {
        encoding: "utf8",
        env: { ...process.env, PATH_GUARD_CANDIDATE: candidate },
      },
    );
    const directoryResult = runGuard("require_root_directory", directoryLink);
    assert.equal(directoryResult.status, 1);
    assert.match(directoryResult.stderr, /Required directory is missing or is a symlink/);

    const fileResult = runGuard("require_root_file", fileLink);
    assert.equal(fileResult.status, 1);
    assert.match(fileResult.stderr, /Required file is missing or is a symlink/);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("deployment lock rejects symlinked lock files", {
  skip: process.platform !== "linux" || !BASH_AVAILABLE,
}, async () => {
  const script = await readFile(path.join(ROOT, "deploy/production/deploy"), "utf8");
  const definition = extractBashFunction(script, "acquire_deployment_lock");
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "deploy-lock-guard-"));
  try {
    const target = path.join(tempDir, "target");
    await writeFile(target, "test-only");
    await symlink(target, path.join(tempDir, "deploy.lock"), "file");
    const result = spawnSync("bash", ["-c", `${definition}\nacquire_deployment_lock`], {
      encoding: "utf8",
      env: { ...process.env, STATE_DIR: tempDir },
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Deployment lock file must not be a symlink/);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("deployment lock uses private state and rejects unsafe existing lock files", {
  skip: process.platform !== "linux" || !BASH_AVAILABLE,
}, async () => {
  const script = await readFile(path.join(ROOT, "deploy/production/deploy"), "utf8");
  const directoryGuard = extractBashFunction(script, "require_root_directory");
  const fileGuard = extractBashFunction(script, "require_root_file");
  const lockGuard = extractBashFunction(script, "acquire_deployment_lock");
  const simulatedStat = `
stat() {
  if [[ "$1" == "-c" && "$2" == "%u %g %a" ]]; then
    local permissions
    permissions="$(command stat -c '%a' -- "$4")"
    printf '%s %s %s\\n' "\${LOCK_TEST_UID:-0}" "\${LOCK_TEST_GID:-0}" "$permissions"
  else
    command stat "$@"
  fi
}
`;
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "deploy-lock-validation-"));
  const lockFile = path.join(tempDir, "deploy.lock");
  try {
    const creationResult = spawnSync(
      "bash",
      ["-c", `${fileGuard}\n${lockGuard}\numask 077\nacquire_deployment_lock`],
      { encoding: "utf8", env: { ...process.env, STATE_DIR: tempDir } },
    );
    assert.equal(creationResult.status, 0, creationResult.stderr);
    assert.equal((await lstat(lockFile)).mode & 0o777, 0o600);

    await chmod(tempDir, 0o755);
    const directoryResult = spawnSync(
      "bash",
      ["-c", `${simulatedStat}\n${directoryGuard}\nrequire_root_directory "$STATE_DIR" private`],
      { encoding: "utf8", env: { ...process.env, STATE_DIR: tempDir } },
    );
    assert.equal(directoryResult.status, 1);
    assert.match(directoryResult.stderr, /Required private directory must have mode 0700/);
    await chmod(tempDir, 0o700);

    await chmod(lockFile, 0o644);
    const permissionResult = spawnSync(
      "bash",
      ["-c", `${simulatedStat}\n${fileGuard}\n${lockGuard}\nacquire_deployment_lock`],
      { encoding: "utf8", env: { ...process.env, STATE_DIR: tempDir } },
    );
    assert.equal(permissionResult.status, 1);
    assert.match(permissionResult.stderr, /Required file has an unsafe permission mode/);

    await chmod(lockFile, 0o600);
    const ownershipResult = spawnSync(
      "bash",
      ["-c", `${simulatedStat}\n${fileGuard}\n${lockGuard}\nacquire_deployment_lock`],
      {
        encoding: "utf8",
        env: { ...process.env, STATE_DIR: tempDir, LOCK_TEST_UID: "1000" },
      },
    );
    assert.equal(ownershipResult.status, 1);
    assert.match(ownershipResult.stderr, /Required file must be owned by root:root/);

    const groupOwnershipResult = spawnSync(
      "bash",
      ["-c", `${simulatedStat}\n${fileGuard}\n${lockGuard}\nacquire_deployment_lock`],
      {
        encoding: "utf8",
        env: { ...process.env, STATE_DIR: tempDir, LOCK_TEST_GID: "1000" },
      },
    );
    assert.equal(groupOwnershipResult.status, 1);
    assert.match(groupOwnershipResult.stderr, /Required file must be owned by root:root/);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("shell scripts and line-ending policy are LF-only", async () => {
  const paths = [
    "deploy/production/deploy",
    "deploy/production/deploy-ssh",
    "deploy/production/verify-postgres-backup",
  ];
  for (const relativePath of paths) {
    const contents = await readFile(path.join(ROOT, relativePath), "utf8");
    assert.doesNotMatch(contents, /\r/, `${relativePath} contains a carriage return`);
  }
  const attributes = await readFile(path.join(ROOT, ".gitattributes"), "utf8");
  assert.match(attributes, /\* text=auto eol=lf/);
  assert.match(attributes, /deploy\/production\/deploy text eol=lf/);
});

test("GitHub Actions Bash run blocks pass syntax validation", { skip: !BASH_AVAILABLE }, async () => {
  const workflowPaths = [
    ".github/workflows/ci-cd.yml",
    ".github/workflows/ssh-connection-test.yml",
  ];
  for (const relativePath of workflowPaths) {
    const workflow = parseYaml(await readFile(path.join(ROOT, relativePath), "utf8"));
    for (const [jobName, job] of Object.entries(workflow.jobs)) {
      for (const step of job.steps ?? []) {
        if (typeof step.run !== "string") continue;
        const result = spawnSync("bash", ["-n"], {
          encoding: "utf8",
          input: step.run,
        });
        assert.equal(result.status, 0, `${relativePath} / ${jobName} / ${step.name ?? step.run}: ${result.stderr}`);
      }
    }
  }
});

test("deployment retains locking, stale-release, backup, health, and app-only rollback gates", async () => {
  const deploy = await readFile(path.join(ROOT, "deploy/production/deploy"), "utf8");
  const sshWrapper = await readFile(path.join(ROOT, "deploy/production/deploy-ssh"), "utf8");
  assert.match(deploy, /flock -n 9/);
  assert.match(deploy, /Refusing stale workflow run/);
  assert.match(deploy, /\[1-9\]\[0-9\]\{0,17\}/);
  assert.match(sshWrapper, /\[1-9\]\[0-9\]\{0,17\}/);
  assert.match(deploy, /stage="creating and verifying PostgreSQL backup"/);
  assert.match(deploy, /pg_restore --list/);
  assert.ok(deploy.indexOf('stage="creating and verifying PostgreSQL backup"') <
    deploy.indexOf('stage="applying Prisma migrations"'));
  assert.ok(deploy.indexOf('stage="applying Prisma migrations"') <
    deploy.indexOf('stage="replacing backend after migration verification"'));
  assert.ok(deploy.indexOf("wait_healthy backend", deploy.indexOf('stage="replacing backend after migration verification"')) <
    deploy.indexOf('stage="replacing frontend after backend health verification"'));
  const rollback = deploy.slice(
    deploy.indexOf("attempt_application_rollback() {"),
    deploy.indexOf("\non_exit() {"),
  );
  assert.doesNotMatch(rollback, /compose.*\bdb\b|pg_restore|migrate deploy|migrate reset|db push/);
  assert.match(deploy, /database_container_after.*database_container_before/);
  assert.match(deploy, /FRONTEND_BIND_ADDRESS must be the IPv4 loopback address/);
  assert.doesNotMatch(deploy, /require_root_directory \/var\/www safe/);
  assert.doesNotMatch(deploy, /require_root_directory \/var\/backups safe/);
  assert.match(deploy, /require_root_directory "\$DEPLOY_DIR" safe/);
  assert.match(deploy, /require_root_owned_directory_chain "\$DEPLOY_DIR"/);
  assert.match(deploy, /require_root_owned_directory_chain "\$\(dirname "\$STATE_DIR"\)"/);
  assert.match(deploy, /require_root_owned_directory_chain "\$\(dirname "\$BACKUP_DIR"\)"/);
  assert.match(deploy, /require_root_directory "\$DEPLOY_DIR\/backend" safe/);
  assert.match(deploy, /COMPOSE_PROJECT must start with a lowercase letter or digit/);
});

test("VPS example settings are present in the deployment configuration documentation", async () => {
  const example = await readFile(path.join(ROOT, "examples/vps-deploy.conf.example"), "utf8");
  const readme = await readFile(path.join(ROOT, "README.md"), "utf8");
  const names = example
    .split(/\r?\n/)
    .map((line) => /^([A-Z_]+)=/.exec(line)?.[1])
    .filter(Boolean);
  for (const name of names) {
    assert.ok(readme.includes(`| \`${name}\` |`), `${name} is missing from the README configuration table`);
  }
});

test("forced SSH wrapper rejects arbitrary commands without invoking deployment", { skip: !BASH_AVAILABLE }, async () => {
  const result = spawnSync("bash", [path.join(ROOT, "deploy/production/deploy-ssh")], {
    encoding: "utf8",
    env: { ...process.env, SSH_ORIGINAL_COMMAND: "connection-test" },
  });
  assert.equal(result.status, 64);
  assert.equal(result.stderr.trim(), SSH_REJECTION_MESSAGE);
});

test("migration manifest pins approved SQL and rejects unapproved or altered migrations", async () => {
  const sql = "CREATE TABLE example (id integer);\n";
  const checksum = createHash("sha256").update(sql).digest("hex");
  const migrations = new Map([["20260101000000_create_example", checksum]]);
  const approved = parseApprovedMigrationManifest(
    `20260101000000_create_example ${checksum}\n`,
    migrations,
  );
  assert.deepEqual(
    validateProductionMigrationStatus(
      "Following migration(s) have not yet been applied:\n20260101000000_create_example\n",
      approved,
      1,
    ),
    ["20260101000000_create_example"],
  );
  assert.throws(
    () => parseApprovedMigrationManifest(`20260101000000_create_example ${"0".repeat(64)}`, migrations),
    /checksum changed/,
  );
  assert.throws(
    () => validateProductionMigrationStatus(
      "Following migration(s) have not yet been applied:\n20260102000000_unreviewed\n",
      approved,
      1,
    ),
    /Unapproved pending migrations/,
  );
});

test("production Environment requires reviewers, prevents self-review, and restricts branches", () => {
  const validEnvironment = {
    name: "production",
    protection_rules: [
      {
        type: "required_reviewers",
        reviewers: [{ type: "User", reviewer: { login: "release-reviewer" } }],
        prevent_self_review: true,
      },
    ],
    deployment_branch_policy: {
      protected_branches: true,
      custom_branch_policies: false,
    },
  };
  assert.doesNotThrow(() => validateProductionEnvironment(validEnvironment));
  const commandResult = spawnSync(
    process.execPath,
    [path.join(ROOT, "backend/scripts/verifyProductionEnvironment.js")],
    { encoding: "utf8", input: JSON.stringify(validEnvironment) },
  );
  assert.equal(commandResult.status, 0, commandResult.stderr);
  assert.match(commandResult.stdout, /PRODUCTION_ENVIRONMENT_PROTECTION=verified/);
  const missingProtectionResult = spawnSync(
    process.execPath,
    [path.join(ROOT, "backend/scripts/verifyProductionEnvironment.js")],
    { encoding: "utf8", input: JSON.stringify({ name: "production" }) },
  );
  assert.equal(missingProtectionResult.status, 1);
  assert.match(missingProtectionResult.stderr, /must require at least one reviewer/);
  assert.throws(
    () => validateProductionEnvironment({ ...validEnvironment, protection_rules: [] }),
    /must require at least one reviewer/,
  );
  assert.throws(
    () => validateProductionEnvironment({
      ...validEnvironment,
      protection_rules: [{ ...validEnvironment.protection_rules[0], prevent_self_review: false }],
    }),
    /must prevent self-review/,
  );
  assert.throws(
    () => validateProductionEnvironment({ ...validEnvironment, deployment_branch_policy: null }),
    /restrict deployments to protected branches/,
  );
});

function response(status, body, headers = {}) {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: body === undefined ? headers : { "content-type": "application/json", ...headers },
  });
}

function responseSequence(...responses) {
  return async () => {
    const next = responses.shift();
    assert.ok(next, "unexpected registry request");
    return next;
  };
}

test("GHCR tag policy accepts only MANIFEST_UNKNOWN and verifies immutable digest", async () => {
  const ref = `ghcr.io/owner/repository-backend:${"a".repeat(40)}`;
  const credentials = { username: "test-user", token: "test-only-placeholder" };
  await assert.doesNotReject(() =>
    verifyTagAbsent(ref, {
      ...credentials,
      fetchImpl: responseSequence(
        response(200, { token: "bearer" }),
        response(404, { errors: [{ code: "MANIFEST_UNKNOWN" }] }),
      ),
    }),
  );
  await assert.rejects(
    verifyTagAbsent(ref, {
      ...credentials,
      fetchImpl: responseSequence(
        response(200, { token: "bearer" }),
        response(404, { errors: [{ code: "NAME_UNKNOWN" }] }),
      ),
    }),
    /REPOSITORY_NOT_FOUND_OR_INACCESSIBLE/,
  );
  const digest = `sha256:${"b".repeat(64)}`;
  await assert.doesNotReject(() =>
    verifyTagDigest(ref, digest, {
      ...credentials,
      fetchImpl: responseSequence(
        response(200, { token: "bearer" }),
        response(200, undefined, { "docker-content-digest": digest }),
      ),
    }),
  );
});

test("failed application health triggers application-only rollback, never database rollback", {
  skip: !BASH_AVAILABLE,
}, async () => {
  const script = (await readFile(path.join(ROOT, "deploy/production/deploy"), "utf8"))
    .replace(/\r\n/g, "\n");
  const extract = (name) => {
    const start = script.indexOf(`${name}() {`);
    assert.notEqual(start, -1, `Could not find ${name}() in deploy script`);
    const end = script.indexOf("\n}\n", start);
    assert.notEqual(end, -1, `Could not find the end of ${name}()`);
    return script.slice(start, end + 2);
  };
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "deploy-recovery-"));
  const scriptPath = path.join(tempDir, "simulate.sh");
  const callsPath = path.join(tempDir, "calls.log");
  const simulation = `#!/usr/bin/env bash
set -Eeuo pipefail
${["cleanup", "wait_healthy", "attempt_application_rollback", "on_exit"].map(extract).join("\n")}
rollback_started=0
compose() {
  printf 'compose %s\\n' "$*" >> "$CALLS"
  if [[ "$1" == "ps" ]]; then printf '%s-container\\n' "$3"; fi
  [[ "$1" != "up" ]] || rollback_started=1
}
docker() {
  if [[ "$1" == "image" ]]; then return 0; fi
  if [[ "$1" == "inspect" ]]; then
    [[ "$rollback_started" == 1 && "$ROLLBACK_HEALTH" == healthy ]] && echo healthy || echo unhealthy
    return 0
  fi
  return 1
}
write_override() { printf 'override\\n' >> "$CALLS"; }
curl() { return 0; }
override_file=""
status_file=""
log_file="test.log"
stage="health check"
apps_update_started=1
rollback_backend_image="ghcr.io/example/backend@sha256:$(printf 'a%.0s' {1..64})"
rollback_frontend_image="ghcr.io/example/frontend@sha256:$(printf 'b%.0s' {1..64})"
trap on_exit EXIT
exit 17
`;
  try {
    await writeFile(scriptPath, simulation, "utf8");
    const result = spawnSync("bash", [scriptPath], {
      encoding: "utf8",
      env: {
        ...process.env,
        CALLS: callsPath,
        ROLLBACK_HEALTH: "healthy",
        FRONTEND_URL: "https://frontend.example.test",
        BACKEND_HEALTH_URL: "https://backend.example.test/health",
      },
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stdout, /APPLICATION_ROLLBACK=success/);
    const calls = await readFile(callsPath, "utf8");
    assert.match(calls, /compose up .* backend/);
    assert.match(calls, /compose up .* frontend/);
    assert.doesNotMatch(calls, /compose .* db/);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});
