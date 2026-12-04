import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { createFileLogger } from "./log.ts";

const config = loadConfig();
const logger = await createFileLogger(config.logFile);
const app = await createApp({
  criteriaDir: config.criteriaDir,
  memberNdjsonDir: config.memberNdjsonDir,
  outputDir: config.outputDir,
  groupsDir: config.groupsDir,
  logger,
  auth: config.auth,
});

const criteria = await countJson(config.criteriaDir);
logger.info("startup", {
  port: config.port,
  criteria,
  criteriaDir: config.criteriaDir,
  memberNdjsonDir: config.memberNdjsonDir,
  outputDir: config.outputDir,
  logFile: config.logFile,
  authEnabled: config.auth.enabled,
  ...(config.auth.enabled ? { oauthClientId: config.auth.clientId } : {}),
});

Deno.serve({
  port: config.port,
  hostname: config.hostname,
  onListen({ hostname, port }) {
    const host = hostname === "0.0.0.0" ? "localhost" : hostname;
    console.log(`FHIR bulk harness listening on http://${host}:${port}`);
  },
}, (req) => app.handle(req));

async function countJson(dir: string): Promise<number> {
  let count = 0;
  for await (const entry of Deno.readDir(dir)) {
    if (entry.isFile && entry.name.endsWith(".json")) count += 1;
  }
  return count;
}
