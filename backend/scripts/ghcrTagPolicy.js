import path from "node:path";
import { fileURLToPath } from "node:url";

const GHCR_REGISTRY = "https://ghcr.io";
const DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/;
const IMAGE_REFERENCE_PATTERN =
  /^ghcr\.io\/([a-z0-9][a-z0-9._-]*)\/([a-z0-9][a-z0-9._-]*):([A-Za-z0-9_][A-Za-z0-9_.-]{0,127})$/i;
const MANIFEST_ACCEPT =
  "application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json";

function parseReference(reference) {
  const match = IMAGE_REFERENCE_PATTERN.exec(reference);
  if (!match) {
    throw new Error(`GHCR_INVALID_IMAGE_REFERENCE: ${reference}`);
  }
  return {
    repository: `${match[1]}/${match[2]}`.toLowerCase(),
    tag: match[3],
  };
}

function requireCredentials({ username, token }) {
  if (!username || !token) {
    throw new Error("GHCR_CREDENTIALS_MISSING: registry username and GITHUB_TOKEN are required.");
  }
}

async function request(fetchImpl, url, options, operation) {
  try {
    return await fetchImpl(url, {
      ...options,
      signal: AbortSignal.timeout(20_000),
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`GHCR_NETWORK_ERROR: ${operation} request failed: ${detail}`);
  }
}

function httpError(operation, response) {
  const status = response.status;
  const retryAfter = response.headers.get("retry-after");
  if (status === 401) {
    return new Error(`GHCR_AUTHENTICATION_FAILED: ${operation} returned HTTP 401.`);
  }
  if (status === 429 || (status === 403 && (retryAfter || response.headers.get("x-ratelimit-remaining") === "0"))) {
    const retry = retryAfter ? ` Retry-After: ${retryAfter}.` : "";
    return new Error(`GHCR_RATE_LIMITED: ${operation} returned HTTP ${status}.${retry}`);
  }
  if (status === 403) {
    return new Error(`GHCR_FORBIDDEN: ${operation} returned HTTP 403; check package access and workflow permissions.`);
  }
  if (status >= 500) {
    return new Error(`GHCR_SERVER_ERROR: ${operation} returned HTTP ${status}.`);
  }
  return new Error(`GHCR_UNEXPECTED_RESPONSE: ${operation} returned HTTP ${status}.`);
}

async function registryToken(repository, credentials, fetchImpl) {
  requireCredentials(credentials);
  const url = new URL("/token", GHCR_REGISTRY);
  url.searchParams.set("service", "ghcr.io");
  url.searchParams.set("scope", `repository:${repository}:pull`);
  const basic = Buffer.from(`${credentials.username}:${credentials.token}`).toString("base64");
  const response = await request(
    fetchImpl,
    url,
    { headers: { authorization: `Basic ${basic}`, accept: "application/json" } },
    "token exchange",
  );
  if (response.status !== 200) {
    throw httpError("token exchange", response);
  }

  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error("GHCR_INVALID_RESPONSE: token exchange returned invalid JSON.");
  }
  const token = result?.token ?? result?.access_token;
  if (typeof token !== "string" || token.length === 0) {
    throw new Error("GHCR_INVALID_RESPONSE: token exchange response did not contain a bearer token.");
  }
  return token;
}

async function manifestResponse(reference, credentials, fetchImpl) {
  const { repository, tag } = parseReference(reference);
  const token = await registryToken(repository, credentials, fetchImpl);
  const url = `${GHCR_REGISTRY}/v2/${repository}/manifests/${encodeURIComponent(tag)}`;
  const response = await request(
    fetchImpl,
    url,
    {
      headers: {
        authorization: `Bearer ${token}`,
        accept: MANIFEST_ACCEPT,
      },
    },
    "manifest lookup",
  );
  return response;
}

async function manifestErrorCode(response, reference) {
  let body;
  try {
    body = await response.json();
  } catch {
    throw new Error(`GHCR_UNEXPECTED_RESPONSE: HTTP 404 for ${reference} did not contain a registry error code.`);
  }
  const codes = Array.isArray(body?.errors)
    ? body.errors.map((error) => (typeof error?.code === "string" ? error.code : null))
    : [];
  if (codes.length === 1 && codes[0] === "MANIFEST_UNKNOWN") {
    return "MANIFEST_UNKNOWN";
  }
  if (codes.includes("NAME_UNKNOWN")) {
    throw new Error(`GHCR_REPOSITORY_NOT_FOUND_OR_INACCESSIBLE: refusing to publish ${reference}.`);
  }
  throw new Error(`GHCR_UNEXPECTED_RESPONSE: HTTP 404 for ${reference} returned no recognized registry error code.`);
}

async function discardBody(response, operation) {
  try {
    await response.body?.cancel();
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`GHCR_NETWORK_ERROR: could not close ${operation} response: ${detail}`);
  }
}

async function verifyManifestAbsent(response, reference) {
  if (response.status === 200) {
    await discardBody(response, "manifest lookup");
    throw new Error(`GHCR_TAG_EXISTS: refusing to overwrite ${reference}.`);
  }
  if (response.status === 404) {
    await manifestErrorCode(response, reference);
    return;
  }
  await discardBody(response, "manifest lookup");
  throw httpError("manifest lookup", response);
}

export async function verifyTagAbsent(reference, credentials = {}) {
  await verifyManifestAbsent(await manifestResponse(reference, credentials, credentials.fetchImpl ?? fetch), reference);
}

export async function verifyTagDigest(reference, expectedDigest, credentials = {}) {
  if (!DIGEST_PATTERN.test(expectedDigest ?? "")) {
    throw new Error("Expected registry digest is invalid.");
  }
  const response = await manifestResponse(reference, credentials, credentials.fetchImpl ?? fetch);
  if (response.status !== 200) {
    if (response.status === 404) {
      await manifestErrorCode(response, reference);
      throw new Error(`GHCR_MANIFEST_NOT_FOUND: ${reference}`);
    }
    await discardBody(response, "manifest lookup");
    throw httpError("manifest lookup", response);
  }
  const actualDigest = response.headers.get("docker-content-digest");
  await discardBody(response, "manifest lookup");
  if (!DIGEST_PATTERN.test(actualDigest ?? "")) {
    throw new Error(`GHCR_INVALID_RESPONSE: registry did not provide a valid manifest digest for ${reference}.`);
  }
  if (actualDigest !== expectedDigest) {
    throw new Error(`Published image tag does not resolve to the expected digest: ${reference}`);
  }
}

function credentialsFromEnvironment() {
  return {
    username: process.env.GHCR_USERNAME,
    token: process.env.GHCR_TOKEN,
  };
}

async function main(args) {
  const credentials = credentialsFromEnvironment();
  if (args[0] === "absent" && args.length === 2) {
    await verifyTagAbsent(args[1], credentials);
    console.log(`VERIFIED_SHA_TAG_ABSENT=${args[1]}`);
    return;
  }
  if (args[0] === "digest" && args.length === 3) {
    await verifyTagDigest(args[1], args[2], credentials);
    console.log(`VERIFIED_SHA_TAG_DIGEST=${args[1]}@${args[2]}`);
    return;
  }
  throw new Error("usage: ghcrTagPolicy.js <absent <image:sha-tag>|digest <image:sha-tag> <sha256:digest>>");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`GHCR_TAG_VERIFICATION_FAILED=${error.message}`);
    process.exitCode = 1;
  });
}
