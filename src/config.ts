import { join } from "node:path";

export interface Config {
  port: number;
  hostname: string;
  dataDir: string;
  criteriaDir: string;
  memberNdjsonDir: string;
  outputDir: string;
  groupsDir: string;
  logFile: string;
  auth: AuthSettings;
}

export interface AuthSettings {
  enabled: boolean;
  clientId: string;
  clientSecret: string;
  tokenTtlSeconds: number;
}

export function loadConfig(cwd = Deno.cwd()): Config {
  const dataDir = Deno.env.get("DATA_DIR") ?? join(cwd, "data");
  const port = Number(Deno.env.get("PORT") ?? "8080");
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(
      `PORT must be an integer from 1 to 65535, got ${Deno.env.get("PORT")}`,
    );
  }
  return {
    port,
    hostname: Deno.env.get("HOST") ?? "0.0.0.0",
    dataDir,
    criteriaDir: join(dataDir, "match-criteria"),
    memberNdjsonDir: join(dataDir, "member-ndjson"),
    outputDir: join(dataDir, "output"),
    groupsDir: join(dataDir, "groups"),
    logFile: Deno.env.get("LOG_FILE") ?? join(cwd, "logs", "requests.log"),
    auth: readAuthSettings((name) => Deno.env.get(name)),
  };
}

export function readAuthSettings(
  getenv: (name: string) => string | undefined,
): AuthSettings {
  const enabled = parseFlag(getenv("AUTH_ENABLED"), "AUTH_ENABLED");
  const tokenTtlSeconds = parseTtl(getenv("OAUTH_TOKEN_TTL_SECONDS"));
  if (!enabled) {
    return { enabled: false, clientId: "", clientSecret: "", tokenTtlSeconds };
  }
  const clientId = getenv("OAUTH_CLIENT_ID")?.trim() ?? "";
  const clientSecret = getenv("OAUTH_CLIENT_SECRET") ?? "";
  if (!clientId || !clientSecret) {
    throw new Error(
      "AUTH_ENABLED=true requires OAUTH_CLIENT_ID and OAUTH_CLIENT_SECRET",
    );
  }
  return { enabled: true, clientId, clientSecret, tokenTtlSeconds };
}

function parseFlag(value: string | undefined, name: string): boolean {
  if (value === undefined || value.trim() === "") return false;
  const normalized = value.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off"].includes(normalized)) return false;
  throw new Error(`${name} must be true or false, got ${value}`);
}

function parseTtl(value: string | undefined): number {
  if (value === undefined || value.trim() === "") return 3600;
  const ttl = Number(value);
  if (!Number.isInteger(ttl) || ttl < 1) {
    throw new Error(
      `OAUTH_TOKEN_TTL_SECONDS must be a positive integer, got ${value}`,
    );
  }
  return ttl;
}
