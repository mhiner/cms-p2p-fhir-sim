export interface IdentifierCriteria {
  system?: string;
  value: string;
}

/** One local member the simulator can match. Loaded from match-criteria/*.json. */
export interface PatientCriteria {
  patientId: string;
  family?: string;
  given?: string[];
  birthDate?: string;
  gender?: string;
  identifiers?: IdentifierCriteria[];
  subscriberIds?: string[];
  /**
   * Reserved for a future consent check. evaluateConsent() ignores this and
   * always permits the member.
   */
  consentConstraint?: boolean;
}

export interface SubmittedMember {
  index: number;
  patient: Record<string, unknown>;
  coverageToMatch: Record<string, unknown>;
  coverageToLink?: Record<string, unknown>;
  consent: Record<string, unknown>;
}

export type MatchOutcome = "matched" | "not-matched" | "consent-constrained";

export interface MemberResult {
  outcome: MatchOutcome;
  submitted: SubmittedMember;
  /** Local patient id when demographics or identifiers matched a criteria file. */
  patientId?: string;
  reason: string;
}

export interface ConsentDecision {
  permitted: boolean;
  reason: string;
}

export type ConsentEvaluator = (
  consent: Record<string, unknown> | undefined,
  criteria: PatientCriteria,
) => ConsentDecision;

export interface OutputFile {
  type: string;
  fileName: string;
  count: number;
}

export type JobKind = "bulk-member-match" | "export" | "davinci-data-export";

export interface Job {
  id: string;
  kind: JobKind;
  groupId?: string;
  requestUrl: string;
  pollsRequired: number;
  pollsCompleted: number;
  status: "in-progress" | "complete" | "cancelled" | "error";
  createdAt: string;
  completedAt?: string;
  expiresAt?: string;
  output?: OutputFile[];
  errors?: OutputFile[];
  errorMessage?: string;
  /** Set once the completing poll starts writing files, so concurrent polls share it. */
  build?: Promise<void>;
  exportRequest?: ExportRequest;
}

export type GroupCategory = "matched" | "not-matched" | "consent-constrained";

export interface StoredGroup {
  id: string;
  category: GroupCategory;
  patientIds: string[];
  resource: Record<string, unknown>;
  createdAt: string;
}

export interface ExportRequest {
  types: string[] | null;
  since?: string;
  until?: string;
  patients: string[] | null;
  exportType?: string;
  typeFilter?: string;
}

export interface HandlerResult {
  response: Response;
  log?: import("./log.ts").LogFields;
}
