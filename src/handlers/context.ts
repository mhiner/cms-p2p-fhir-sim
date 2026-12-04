// Shared state passed into every handler.
// options are the directories, logger, clock, and optional OAuth settings.
// groups and jobs are the in-memory stores. tokens holds bearer tokens issued
// while auth is enabled. now() is injectable so tests can expire tokens.

import type { TokenStore } from "../auth.ts";
import type { AuthSettings } from "../config.ts";
import type { Logger } from "../log.ts";
import type { GroupStore, JobStore } from "../store.ts";

export interface AppOptions {
  /** data/match-criteria. One JSON file per patient the harness can match. */
  criteriaDir: string;
  /** data/member-ndjson/{patientId}/{ResourceType}.ndjson. */
  memberNdjsonDir: string;
  /** data/output/{jobId}. Concatenated files and match-result NDJSON. */
  outputDir: string;
  /** data/groups. Persisted Group resources so GET /fhir/Group survives a restart. */
  groupsDir: string;
  logger: Logger;
  /** Test hook. Production uses a random count from 2 through 20. */
  randomPolls?: () => number;
  /** Test hook. Production uses the current time. */
  now?: () => Date;
  /** Absent or enabled:false leaves every route open. */
  auth?: AuthSettings;
}

export interface AppContext {
  options: AppOptions;
  /** Match Groups, including the fictitious matched-group id used by export. */
  groups: GroupStore;
  /** In-memory match and export jobs. Lost on restart; output files on disk are not. */
  jobs: JobStore;
  /** Bearer tokens issued by /oauth/token. Checked by the gate in app.ts. */
  tokens: TokenStore;
  now(): Date;
}

/** Stand-in used when the process was started without AUTH_ENABLED. */
export const disabledAuth: AuthSettings = {
  enabled: false,
  clientId: "",
  clientSecret: "",
  tokenTtlSeconds: 3600,
};

/** Auth settings for this process, or disabledAuth when none were configured. */
export function authSettings(options: AppOptions): AuthSettings {
  return options.auth ?? disabledAuth;
}
