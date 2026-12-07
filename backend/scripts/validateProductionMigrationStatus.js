import {
  loadProductionMigrationPolicy,
  validateProductionMigrationStatus,
} from "./productionMigrationPolicy.js";

async function main() {
  const { approvedMigrations } = await loadProductionMigrationPolicy();
  let status = "";
  for await (const chunk of process.stdin) status += chunk;
  const exitCode = Number(process.env.PRISMA_MIGRATE_STATUS_EXIT_CODE ?? "0");
  const pending = validateProductionMigrationStatus(status, approvedMigrations, exitCode);
  console.log(`PENDING_MIGRATION_COUNT=${pending.length}`);
}

main().catch((error) => {
  console.error(`MIGRATION APPROVAL CHECK FAILED: ${error.message}`);
  process.exitCode = 1;
});
