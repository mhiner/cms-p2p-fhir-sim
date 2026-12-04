import { join } from "node:path";

import type {
  ConsentEvaluator,
  MemberResult,
  PatientCriteria,
  SubmittedMember,
} from "../types.ts";
import { evaluateConsent } from "./consent.ts";

const PATIENT_ID = /^[A-Za-z0-9._-]+$/;

export async function readCriteriaDir(dir: string): Promise<PatientCriteria[]> {
  let entries: Deno.DirEntry[];
  try {
    entries = [];
    for await (const entry of Deno.readDir(dir)) entries.push(entry);
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) {
      throw new Error(`Match criteria directory not found: ${dir}`);
    }
    throw error;
  }

  const loaded: PatientCriteria[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (!entry.isFile || !entry.name.endsWith(".json")) continue;
    const path = join(dir, entry.name);
    const parsed = parseCriteria(entry.name, await Deno.readTextFile(path));
    if (seen.has(parsed.patientId)) {
      throw new Error(
        `Duplicate patientId ${parsed.patientId} in ${entry.name}`,
      );
    }
    seen.add(parsed.patientId);
    loaded.push(parsed);
  }
  loaded.sort((a, b) => a.patientId.localeCompare(b.patientId));
  return loaded;
}

export function parseCriteria(fileName: string, text: string): PatientCriteria {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error(`${fileName} is not valid JSON`);
  }
  if (!isRecord(raw)) throw new Error(`${fileName} must contain a JSON object`);
  const patientId = stringField(raw.patientId);
  if (!patientId || !PATIENT_ID.test(patientId)) {
    throw new Error(
      `${fileName} needs a patientId made of letters, numbers, '.', '_' or '-'`,
    );
  }
  const criteria: PatientCriteria = {
    patientId,
    family: optionalString(raw.family),
    given: stringList(raw.given),
    birthDate: optionalString(raw.birthDate),
    gender: optionalString(raw.gender)?.toLowerCase(),
    identifiers: identifiers(raw.identifiers, fileName),
    subscriberIds: stringList(raw.subscriberIds),
    consentConstraint: raw.consentConstraint === true,
  };
  const hasNameKey = Boolean(criteria.family && criteria.birthDate);
  const hasIdKey = (criteria.identifiers?.length ?? 0) > 0 ||
    (criteria.subscriberIds?.length ?? 0) > 0;
  if (!hasNameKey && !hasIdKey) {
    throw new Error(
      `${fileName} needs family and birthDate, or at least one identifier or subscriberId`,
    );
  }
  return criteria;
}

export function classifyMembers(
  members: SubmittedMember[],
  criteria: PatientCriteria[],
  consent: ConsentEvaluator = evaluateConsent,
): MemberResult[] {
  return members.map((submitted) =>
    classifyMember(submitted, criteria, consent)
  );
}

function classifyMember(
  submitted: SubmittedMember,
  criteria: PatientCriteria[],
  consent: ConsentEvaluator,
): MemberResult {
  const hits = criteria.filter((candidate) =>
    memberMatches(submitted, candidate)
  );
  if (hits.length === 0) {
    return {
      outcome: "not-matched",
      submitted,
      reason: "no criteria file matched",
    };
  }
  if (hits.length > 1) {
    return {
      outcome: "not-matched",
      submitted,
      reason: `ambiguous match: ${hits.map((hit) => hit.patientId).join(", ")}`,
    };
  }
  const matched = hits[0];
  const decision = consent(submitted.consent, matched);
  if (!decision.permitted) {
    return {
      outcome: "consent-constrained",
      submitted,
      patientId: matched.patientId,
      reason: decision.reason,
    };
  }
  return {
    outcome: "matched",
    submitted,
    patientId: matched.patientId,
    reason: decision.reason,
  };
}

function memberMatches(
  submitted: SubmittedMember,
  criteria: PatientCriteria,
): boolean {
  const patient = submitted.patient;
  const birthDate = optionalString(patient.birthDate);
  const gender = optionalString(patient.gender)?.toLowerCase();
  const { family, given } = officialName(patient);
  if (conflicts(birthDate, criteria.birthDate, false)) return false;
  if (conflicts(gender, criteria.gender, true)) return false;

  if (identifiersOverlap(submitted, criteria)) {
    if (conflicts(family, criteria.family, true)) return false;
    return true;
  }

  if (!criteria.family || !criteria.birthDate) return false;
  if (!family || !birthDate) return false;
  if (norm(family) !== norm(criteria.family)) return false;
  if (birthDate.trim() !== criteria.birthDate.trim()) return false;
  const wanted = (criteria.given ?? []).map(norm).filter(Boolean);
  const got = given.map(norm).filter(Boolean);
  if (
    wanted.length > 0 && got.length > 0 &&
    !wanted.some((name) => got.includes(name))
  ) {
    return false;
  }
  return true;
}

function identifiersOverlap(
  submitted: SubmittedMember,
  criteria: PatientCriteria,
): boolean {
  const submittedIds = new Set(collectSubmittedIds(submitted).map(norm));
  if (submittedIds.size === 0) return false;
  const localIds = [
    ...(criteria.identifiers ?? []).map((id) => id.value),
    ...(criteria.subscriberIds ?? []),
  ];
  return localIds.some((value) => submittedIds.has(norm(value)));
}

function collectSubmittedIds(submitted: SubmittedMember): string[] {
  const values: string[] = [];
  pushIdentifiers(values, submitted.patient.identifier);
  pushIdentifiers(values, submitted.coverageToMatch.identifier);
  const subscriberId = optionalString(submitted.coverageToMatch.subscriberId);
  if (subscriberId) values.push(subscriberId);
  if (submitted.coverageToLink) {
    pushIdentifiers(values, submitted.coverageToLink.identifier);
    const linkSubscriber = optionalString(
      submitted.coverageToLink.subscriberId,
    );
    if (linkSubscriber) values.push(linkSubscriber);
  }
  return values;
}

function pushIdentifiers(values: string[], identifier: unknown): void {
  if (!Array.isArray(identifier)) return;
  for (const entry of identifier) {
    if (!isRecord(entry)) continue;
    const value = optionalString(entry.value);
    if (value) values.push(value);
  }
}

function officialName(
  patient: Record<string, unknown>,
): { family?: string; given: string[] } {
  const names = Array.isArray(patient.name)
    ? patient.name.filter(isRecord)
    : [];
  const official = names.find((name) => name.use === "official") ?? names[0];
  if (!official) return { given: [] };
  return {
    family: optionalString(official.family),
    given: stringList(official.given) ?? [],
  };
}

function conflicts(left?: string, right?: string, fold = true): boolean {
  if (!left || !right) return false;
  const a = fold ? norm(left) : left.trim();
  const b = fold ? norm(right) : right.trim();
  return a !== b;
}

function norm(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

function identifiers(
  value: unknown,
  fileName: string,
): PatientCriteria["identifiers"] {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) {
    throw new Error(`${fileName} identifiers must be an array`);
  }
  const parsed = [];
  for (const entry of value) {
    if (!isRecord(entry) || !optionalString(entry.value)) {
      throw new Error(`${fileName} identifier entries need a value`);
    }
    parsed.push({
      system: optionalString(entry.system),
      value: String(entry.value).trim(),
    });
  }
  return parsed;
}

function stringList(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) return undefined;
  return value.filter((item): item is string => typeof item === "string").map((
    item,
  ) => item.trim());
}

function stringField(value: unknown): string | undefined {
  return typeof value === "string" ? value.trim() : undefined;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== ""
    ? value.trim()
    : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
