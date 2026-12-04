import { fictitiousGroupId } from "../http.ts";
import type { GroupCategory, MemberResult, StoredGroup } from "../types.ts";

const MATCH_PROFILE =
  "http://hl7.org/fhir/us/davinci-pdex/StructureDefinition/pdex-member-match-group";
const NO_MATCH_PROFILE =
  "http://hl7.org/fhir/us/davinci-pdex/StructureDefinition/pdex-member-no-match-group";
const RESULT_SYSTEM =
  "http://hl7.org/fhir/us/davinci-pdex/CodeSystem/PdexMultiMemberMatchResultCS";
const MATCH_EXTENSION =
  "http://hl7.org/fhir/us/davinci-pdex/StructureDefinition/base-ext-match-parameters";
const PARAMETERS_PROFILE =
  "http://hl7.org/fhir/us/davinci-pdex/StructureDefinition/pdex-parameters-multi-member-match-bundle-out";
const PAYER_NPI_SYSTEM = "http://hl7.org/fhir/sid/us-npi";
const PAYER_NPI = "9876543210";
const PAYER_DISPLAY = "Example Prior Payer";
const GROUP_IDENTIFIER_SYSTEM =
  "https://example-prior-payer.test/member-match-group";

const CATEGORY_CODE: Record<
  GroupCategory,
  { code: string; display: string; name: string }
> = {
  "matched": { code: "match", display: "Matched", name: "Matched members" },
  "not-matched": {
    code: "nomatch",
    display: "Not matched",
    name: "Non-matched members",
  },
  "consent-constrained": {
    code: "consentconstraint",
    display: "Consent constrained",
    name: "Consent-constrained members",
  },
};

export interface BuiltMatch {
  matched: StoredGroup;
  unmatched?: StoredGroup;
  consentConstrained?: StoredGroup;
  parameters: Record<string, unknown>;
}

export function buildMatchGroups(
  results: MemberResult[],
  now: Date,
): BuiltMatch {
  const matched = buildStoredGroup(
    "matched",
    results.filter((result) => result.outcome === "matched"),
    now,
  );
  const unmatchedResults = results.filter((result) =>
    result.outcome === "not-matched"
  );
  const constrainedResults = results.filter((result) =>
    result.outcome === "consent-constrained"
  );
  const unmatched = unmatchedResults.length
    ? buildStoredGroup("not-matched", unmatchedResults, now)
    : undefined;
  const consentConstrained = constrainedResults.length
    ? buildStoredGroup("consent-constrained", constrainedResults, now)
    : undefined;

  const parameter = [
    { name: "MatchedMembers", resource: matched.resource },
  ];
  if (unmatched) {
    parameter.push({ name: "NonMatchedMembers", resource: unmatched.resource });
  }
  if (consentConstrained) {
    parameter.push({
      name: "ConsentConstrainedMembers",
      resource: consentConstrained.resource,
    });
  }

  return {
    matched,
    unmatched,
    consentConstrained,
    parameters: {
      resourceType: "Parameters",
      meta: { profile: [PARAMETERS_PROFILE] },
      parameter,
    },
  };
}

function buildStoredGroup(
  category: GroupCategory,
  results: MemberResult[],
  now: Date,
): StoredGroup {
  const id = fictitiousGroupId();
  const meta = CATEGORY_CODE[category];
  const usedIds = new Set<string>();
  const contained: Record<string, unknown>[] = [];
  const members = results.map((result) => {
    const containedId = uniqueContainedId(
      result.submitted.patient,
      result.submitted.index,
      usedIds,
    );
    contained.push(sanitizeContained(result.submitted.patient, containedId));
    const reference = result.patientId && category !== "not-matched"
      ? `Patient/${result.patientId}`
      : `#${containedId}`;
    return {
      entity: {
        reference,
        display: patientLabel(result.submitted.patient),
        extension: [
          {
            url: MATCH_EXTENSION,
            valueReference: { reference: `#${containedId}` },
          },
        ],
      },
      inactive: false,
    };
  });

  const coding = {
    system: RESULT_SYSTEM,
    code: meta.code,
    display: meta.display,
  };
  const date = now.toISOString().slice(0, 10);
  const resource: Record<string, unknown> = {
    resourceType: "Group",
    id,
    meta: {
      lastUpdated: now.toISOString(),
      profile: [category === "matched" ? MATCH_PROFILE : NO_MATCH_PROFILE],
    },
    identifier: [{ system: GROUP_IDENTIFIER_SYSTEM, value: id }],
    active: true,
    type: "person",
    actual: true,
    code: { coding: [coding] },
    name: meta.name,
    managingEntity: {
      identifier: { system: PAYER_NPI_SYSTEM, value: PAYER_NPI },
      display: PAYER_DISPLAY,
    },
    characteristic: [
      {
        code: { coding: [coding] },
        valueReference: {
          identifier: { system: PAYER_NPI_SYSTEM, value: PAYER_NPI },
          display: PAYER_DISPLAY,
        },
        exclude: false,
        period: { start: date },
      },
    ],
    quantity: members.length,
  };
  if (contained.length) resource.contained = contained;
  if (members.length) resource.member = members;

  const patientIds = [
    ...new Set(
      results.flatMap((result) => result.patientId ? [result.patientId] : []),
    ),
  ];
  return { id, category, patientIds, resource, createdAt: now.toISOString() };
}

function uniqueContainedId(
  patient: Record<string, unknown>,
  index: number,
  used: Set<string>,
): string {
  const raw = typeof patient.id === "string" && patient.id.trim() !== ""
    ? patient.id.trim()
    : `submitted-${index + 1}`;
  let id = raw;
  let suffix = 2;
  while (used.has(id)) id = `${raw}-${suffix++}`;
  used.add(id);
  return id;
}

function sanitizeContained(
  patient: Record<string, unknown>,
  id: string,
): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...patient, id };
  delete copy.contained;
  if (isRecord(copy.meta)) {
    const meta = { ...copy.meta };
    delete meta.versionId;
    delete meta.lastUpdated;
    delete meta.security;
    if (Object.keys(meta).length === 0) delete copy.meta;
    else copy.meta = meta;
  }
  return copy;
}

function patientLabel(patient: Record<string, unknown>): string {
  const names = Array.isArray(patient.name)
    ? patient.name.filter(isRecord)
    : [];
  const official = names.find((name) => name.use === "official") ?? names[0];
  if (!official) return "Unknown";
  const family = typeof official.family === "string" ? official.family : "";
  const given = Array.isArray(official.given)
    ? official.given.filter((part) => typeof part === "string").join(" ")
    : "";
  return [family, given].filter(Boolean).join(", ") || "Unknown";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
