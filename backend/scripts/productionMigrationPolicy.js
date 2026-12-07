import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const BACKEND_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const APPROVED_MIGRATIONS_PATH = path.join(
  BACKEND_ROOT,
  "prisma",
  "production-approved-migrations.txt",
);
export const MIGRATION_ID_PATTERN = /^\d{14}_[a-z0-9]+(?:_[a-z0-9]+)*$/;
const CHECKSUM_PATTERN = /^[0-9a-f]{64}$/;

function fail(message) {
  throw new Error(message);
}

function normalizeMigrationSql(value) {
  return value.toString("utf8").replace(/\r\n?/g, "\n");
}

export function parseApprovedMigrationManifest(contents, migrations) {
  if (typeof contents !== "string") {
    fail("production migration approval manifest is missing or unreadable.");
  }

  const approvedMigrations = new Set();
  for (const [index, rawLine] of contents.split(/\r?\n/).entries()) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const [name, checksum, ...extra] = line.split(/\s+/);
    if (
      extra.length ||
      !MIGRATION_ID_PATTERN.test(name ?? "") ||
      !CHECKSUM_PATTERN.test(checksum ?? "")
    ) {
      fail(`invalid production migration approval on line ${index + 1}; expected <migration-id> <sha256>.`);
    }
    if (approvedMigrations.has(name)) {
      fail(`production migration approval manifest contains a duplicate entry: ${name}`);
    }
    if (!migrations.has(name)) {
      fail(`production migration approval references a missing migration directory: ${name}`);
    }
    if (migrations.get(name) !== checksum) {
      fail(`approved migration SQL checksum changed: ${name}`);
    }
    approvedMigrations.add(name);
  }
  return approvedMigrations;
}

export async function loadApprovedMigrationManifest(
  migrations,
  manifestPath = APPROVED_MIGRATIONS_PATH,
) {
  let contents;
  try {
    contents = await readFile(manifestPath, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") {
      fail(`production migration approval manifest is missing: ${manifestPath}`);
    }
    throw error;
  }
  return parseApprovedMigrationManifest(contents, migrations);
}

export function validateProductionMigrationStatus(status, approvedMigrations, exitCode = 0) {
  if (
    typeof status !== "string" ||
    !(approvedMigrations instanceof Set) ||
    !Number.isInteger(exitCode) ||
    exitCode < 0
  ) {
    fail("migration status and validated production approvals are required.");
  }
  if (exitCode !== 0 && exitCode !== 1) {
    fail(`Prisma migration status returned an unsupported exit code: ${exitCode}.`);
  }
  if (/^[ \t]*(?:Error\b|P\d{4}\b|(?:The )?Following migration(?:\(s\)|s)? (?:have|has) failed:)/im.test(status)) {
    fail("Prisma reported a migration error or failed migration.");
  }

  const marker = /^Following migration(?:\(s\)|s)? have not yet been applied:[ \t]*$/im;
  const markerMatch = status.match(marker);
  const upToDate = status.includes("Database schema is up to date");
  if (upToDate && markerMatch) fail("Prisma migration status contains conflicting results.");
  if (upToDate) {
    if (exitCode !== 0) fail("Prisma migration status returned a nonzero exit code without pending migrations.");
    return [];
  }
  if (!markerMatch) fail("Unrecognized Prisma migration status; refusing to proceed.");

  const lines = status
    .slice(markerMatch.index + markerMatch[0].length)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const guidance = [
    "To apply migrations in development run prisma migrate dev.",
    "To apply migrations in production run prisma migrate deploy.",
  ];
  const guidanceStart = lines.findIndex((line) => guidance.includes(line));
  const migrationLines = guidanceStart === -1 ? lines : lines.slice(0, guidanceStart);
  const trailingLines = guidanceStart === -1 ? [] : lines.slice(guidanceStart);
  if (
    trailingLines.length &&
    (trailingLines.length !== guidance.length ||
      trailingLines.some((line, index) => line !== guidance[index]))
  ) {
    fail("Prisma reported unexpected content after its pending migration list.");
  }
  const names = migrationLines.map((line) => {
    const match = /^(?:[-*]\s*)?([0-9]{14}_[A-Za-z0-9_]+)$/.exec(line);
    if (!match) fail("Prisma reported unexpected content after its pending migration list.");
    return match[1];
  });
  if (!names.length) fail("Prisma reported pending migrations but no names could be validated.");
  if (names.length !== new Set(names).size) fail("Prisma reported a duplicate pending migration ID.");
  const unapproved = names.filter((name) => !approvedMigrations.has(name));
  if (unapproved.length) fail(`Unapproved pending migrations: ${unapproved.sort().join(", ")}`);
  return names;
}

export async function loadProductionMigrationPolicy({
  migrationsRoot = path.join(BACKEND_ROOT, "prisma", "migrations"),
  manifestPath = APPROVED_MIGRATIONS_PATH,
} = {}) {
  const directories = (await readdir(migrationsRoot, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  const migrations = new Map();
  for (const name of directories) {
    if (!MIGRATION_ID_PATTERN.test(name)) fail(`checked-in migration directory has an invalid ID: ${name}`);
    const sql = await readFile(path.join(migrationsRoot, name, "migration.sql"));
    migrations.set(name, createHash("sha256").update(normalizeMigrationSql(sql)).digest("hex"));
  }
  const approvedMigrations = await loadApprovedMigrationManifest(migrations, manifestPath);
  return { migrations, approvedMigrations };
}
