import { classifyMembers, parseCriteria } from "../src/fhir/match.ts";
import { evaluateConsent } from "../src/fhir/consent.ts";
import { randomPollCount } from "../src/http.ts";
import type { PatientCriteria, SubmittedMember } from "../src/types.ts";
import { assert, assertEquals } from "./assert.ts";

const patricia: PatientCriteria = {
  patientId: "1001",
  family: "Person",
  given: ["Patricia", "Ann"],
  birthDate: "1974-12-25",
  gender: "female",
  identifiers: [{ value: "55678" }],
  subscriberIds: ["55678"],
};

function submitted(overrides: {
  id?: string;
  family?: string;
  given?: string[];
  birthDate?: string;
  gender?: string;
  identifier?: string;
  subscriberId?: string;
}): SubmittedMember {
  return {
    index: 0,
    patient: {
      resourceType: "Patient",
      id: overrides.id ?? "submitted",
      ...(overrides.identifier
        ? { identifier: [{ value: overrides.identifier }] }
        : {}),
      name: [{
        use: "official",
        ...(overrides.family ? { family: overrides.family } : {}),
        ...(overrides.given ? { given: overrides.given } : {}),
      }],
      ...(overrides.gender ? { gender: overrides.gender } : {}),
      ...(overrides.birthDate ? { birthDate: overrides.birthDate } : {}),
    },
    coverageToMatch: {
      resourceType: "Coverage",
      ...(overrides.subscriberId
        ? { subscriberId: overrides.subscriberId }
        : {}),
    },
    consent: {
      resourceType: "Consent",
      status: "active",
      provision: { type: "permit" },
    },
  };
}

Deno.test("matches on family name and birth date, ignoring case", () => {
  const [result] = classifyMembers([
    submitted({
      family: "person",
      given: ["patricia"],
      birthDate: "1974-12-25",
      gender: "female",
    }),
  ], [patricia]);
  assertEquals(result.outcome, "matched");
  assertEquals(result.patientId, "1001");
});

Deno.test("matches on subscriber id when the family name is omitted", () => {
  const [result] = classifyMembers([
    submitted({
      birthDate: "1974-12-25",
      gender: "female",
      subscriberId: "55678",
    }),
  ], [patricia]);
  assertEquals(result.outcome, "matched");
  assertEquals(result.patientId, "1001");
});

Deno.test("does not match when the member id agrees but birth date conflicts", () => {
  const [result] = classifyMembers([
    submitted({
      family: "Person",
      birthDate: "1999-01-01",
      identifier: "55678",
    }),
  ], [patricia]);
  assertEquals(result.outcome, "not-matched");
});

Deno.test("does not match when the member id agrees but the family name conflicts", () => {
  const [result] = classifyMembers([
    submitted({
      family: "Smith",
      birthDate: "1974-12-25",
      identifier: "55678",
    }),
  ], [patricia]);
  assertEquals(result.outcome, "not-matched");
});

Deno.test("does not match when none of the given names overlap", () => {
  const [result] = classifyMembers([
    submitted({
      family: "Person",
      given: ["Zoe"],
      birthDate: "1974-12-25",
      gender: "female",
    }),
  ], [patricia]);
  assertEquals(result.outcome, "not-matched");
});

Deno.test("an unknown member is not matched and consent is not consulted", () => {
  let calls = 0;
  const [result] = classifyMembers(
    [submitted({ family: "Noone", birthDate: "2001-02-03" })],
    [patricia],
    () => {
      calls += 1;
      return { permitted: false, reason: "should not run" };
    },
  );
  assertEquals(result.outcome, "not-matched");
  assertEquals(calls, 0);
});

Deno.test("a demographic match with a failing consent check is consent-constrained", () => {
  const [result] = classifyMembers(
    [submitted({
      family: "Person",
      given: ["Patricia"],
      birthDate: "1974-12-25",
      gender: "female",
    })],
    [patricia],
    () => ({ permitted: false, reason: "consent expired" }),
  );
  assertEquals(result.outcome, "consent-constrained");
  assertEquals(result.patientId, "1001");
  assertEquals(result.reason, "consent expired");
});

Deno.test("ambiguous criteria files are not matched", () => {
  const twin = { ...patricia, patientId: "1002" };
  const [result] = classifyMembers([
    submitted({
      family: "Person",
      given: ["Patricia"],
      birthDate: "1974-12-25",
      gender: "female",
    }),
  ], [patricia, twin]);
  assertEquals(result.outcome, "not-matched");
  assert(
    result.reason.includes("1001") && result.reason.includes("1002"),
    result.reason,
  );
});

Deno.test("the consent stub permits a member flagged consentConstraint", () => {
  const flagged: PatientCriteria = { ...patricia, consentConstraint: true };
  const decision = evaluateConsent({
    resourceType: "Consent",
    status: "rejected",
  }, flagged);
  assertEquals(decision.permitted, true);
  const [result] = classifyMembers([
    submitted({
      family: "Person",
      given: ["Ann"],
      birthDate: "1974-12-25",
      gender: "female",
    }),
  ], [flagged]);
  assertEquals(result.outcome, "matched");
  assertEquals(result.patientId, "1001");
});

Deno.test("criteria files need a name and birth date or an identifier", () => {
  let failed = false;
  try {
    parseCriteria(
      "empty.json",
      JSON.stringify({ patientId: "1", gender: "female" }),
    );
  } catch (error) {
    failed = true;
    assert(
      error instanceof Error && error.message.includes("empty.json"),
      String(error),
    );
  }
  assert(failed, "expected parseCriteria to throw");
});

Deno.test("export poll counts stay inside 2 through 20", () => {
  for (let i = 0; i < 200; i++) {
    const count = randomPollCount();
    assert(count >= 2 && count <= 20, `poll count ${count}`);
  }
});
