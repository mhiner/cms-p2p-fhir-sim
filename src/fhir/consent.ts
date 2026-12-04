import type { ConsentDecision, PatientCriteria } from "../types.ts";

/**
 * Consent gate for a member who already matched a local patient.
 *
 * Stub: always permits. classifyMembers() still calls this for every
 * demographic match, so replacing the body is enough to start returning
 * consent-constrained members. A future check can read the submitted
 * Consent (status, scope, provision, period) and criteria.consentConstraint.
 */
export function evaluateConsent(
  _consent: Record<string, unknown> | undefined,
  _criteria: PatientCriteria,
): ConsentDecision {
  return {
    permitted: true,
    reason: "consent stub permits every matched member",
  };
}
