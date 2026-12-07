import path from "node:path";
import { fileURLToPath } from "node:url";

export function validateProductionEnvironment(environment) {
  if (!environment || typeof environment !== "object" || environment.name !== "production") {
    throw new Error("GitHub production Environment response is missing or has an unexpected name.");
  }

  const protectionRules = Array.isArray(environment.protection_rules)
    ? environment.protection_rules
    : [];
  const reviewerRule = protectionRules.find((rule) => rule?.type === "required_reviewers");
  if (!reviewerRule || !Array.isArray(reviewerRule.reviewers) || reviewerRule.reviewers.length === 0) {
    throw new Error("The production Environment must require at least one reviewer.");
  }
  if (reviewerRule.prevent_self_review !== true) {
    throw new Error("The production Environment must prevent self-review.");
  }
  if (environment.deployment_branch_policy?.protected_branches !== true) {
    throw new Error("The production Environment must restrict deployments to protected branches.");
  }
}

async function main() {
  let contents = "";
  for await (const chunk of process.stdin) contents += chunk;
  const environment = JSON.parse(contents);
  validateProductionEnvironment(environment);
  console.log("PRODUCTION_ENVIRONMENT_PROTECTION=verified");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`PRODUCTION_ENVIRONMENT_CHECK_FAILED=${error.message}`);
    process.exitCode = 1;
  });
}
