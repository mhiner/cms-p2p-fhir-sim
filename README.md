# Payer-to-payer bulk FHIR test harness

A Deno server that simulates the Da Vinci PDex bulk payer-to-payer exchange:
`$bulk-member-match`, then `$export` or `$davinci-data-export`. Member data
lives in files. Nothing here is a real payer. OAuth is off unless
`AUTH_ENABLED=true`.

## Run

```sh
deno task start
```

The server listens on `http://localhost:8080`. Override with `PORT`, `HOST`,
`DATA_DIR`, and `LOG_FILE`.

## Authentication

Off by default, so the sample curl commands work without a token. Turn it on
when you start the process:

```sh
AUTH_ENABLED=true \
OAUTH_CLIENT_ID=harness \
OAUTH_CLIENT_SECRET=harness-secret \
deno task start
```

`OAUTH_TOKEN_TTL_SECONDS` defaults to 3600. The client id and secret are static.
`POST /oauth/token` mints a new bearer token on each call. Send the secret in
the form body or as HTTP Basic, not as the bearer token.

```sh
curl -s -X POST http://localhost:8080/oauth/token \
  -H 'Content-Type: application/x-www-form-urlencoded' \
  -d 'grant_type=client_credentials&client_id=harness&client_secret=harness-secret'
```

With auth on, `/fhir` operations and `/external-files` downloads require
`Authorization: Bearer <access_token>`. `/health`, `/`, `/fhir/metadata`, and
the token endpoint stay open. Manifests set `requiresAccessToken` to match the
switch. Tokens live in memory and disappear on restart. The secret is not
written to the request log.

Every request is written to the terminal and to `logs/requests.log`, including
downloads of the final NDJSON files. Authorization header values are not logged.

## Data layout

```
data/match-criteria/{patientId}.json     # who can match
data/member-ndjson/{patientId}/{Type}.ndjson
data/output/{jobId}/                     # files built for a job
data/groups/{groupId}.json               # groups saved after a match
```

A criteria file needs `patientId` plus either `family` and `birthDate`, or an
identifier / `subscriberIds` entry. `consentConstraint` is ignored for now but will be ised to simulate informed consent failures.

Per-patient NDJSON is one FHIR resource per line, one file per resource type
(`Patient.ndjson`, `Coverage.ndjson`, and so on). To add a member, add both a
criteria file and a directory of NDJSON files under the same patient id.

`deno run --allow-read --allow-write scripts/generate-fixtures.ts` rewrites the
sample members.

## Match

`POST /fhir/Group/$bulk-member-match` with `Prefer: respond-async` and a
Parameters body. Each `MemberBundle` part needs `MemberPatient`,
`CoverageToMatch`, and `Consent`. `CoverageToLink` is optional. See
`examples/bulk-member-match-request.json`.

A submitted member matches a criteria file when birth date and gender do not
conflict and either:

- an identifier or subscriber id matches, and the family name does not conflict,
  or
- family name and birth date match, and at least one given name overlaps when
  both sides have given names

The first status poll returns the bulk-data manifest. The matched group is
always present. Non-matched and consent-constrained groups are present only when
someone landed in that bucket. The consent check is `evaluateConsent()` in
`src/fhir/consent.ts`. It always permits, so the consent-constrained group stays
empty until that function is replaced.

The fictitious matched group id is the `Group.id` inside `MatchedMembers.ndjson`
and the `X-Matched-Group-Id` response header. Use it as `{id}` in the export
URLs. `GET /fhir/Group/{id}` reads the group back.

## Export

Both operations export the patients on the matched group, concatenate each
resource type across those patients, and write the result under
`data/output/{jobId}/`.

- `GET /fhir/Group/{id}/$export` (query parameters `_type`, `_since`, `_until`,
  `_outputFormat`)
- `POST /fhir/Group/{id}/$davinci-data-export` (Parameters body; `exportType` is
  `hl7.fhir.us.davinci-pdex#payertopayer` when sent)

`GET` is also accepted for `$davinci-data-export`, and `POST` for `$export`.

The kickoff response is `202 Accepted` with `Content-Location`. A random count
from 2 through 20, logged as `pollsRequired`, is how many status polls return
`202` with `Retry-After: 1` and `X-Progress`. The next status poll returns the
file manifest. `_type`, `_since`, `_until`, and `patient` are applied.
`_typeFilter` is logged and not applied.

Manifest file URLs use `/external-files/{jobId}/{Type}.ndjson` on this same
server. That path stands in for a separate file host. `DELETE` on the status URL
cancels the job and removes those files.

Match results are ready on the first status poll. Export and match jobs live in
memory and do not survive a restart. Saved groups do.

## Sample exchange

```sh
location=$(curl -sD - -o /dev/null \
  -H 'Prefer: respond-async' \
  -H 'Content-Type: application/fhir+json' \
  --data @examples/bulk-member-match-request.json \
  'http://localhost:8080/fhir/Group/$bulk-member-match' \
  | awk 'tolower($1)=="content-location:" { print $2 }' | tr -d '\r')

curl -s "$location"
```

Read `X-Matched-Group-Id` from the kickoff response, then:

```sh
curl -sD - -o /dev/null \
  -H 'Prefer: respond-async' \
  -H 'Content-Type: application/fhir+json' \
  --data @examples/davinci-data-export-request.json \
  "http://localhost:8080/fhir/Group/${groupId}/\$davinci-data-export"
```

Poll the `Content-Location` URL until the body is a manifest, then GET each
`output[].url`.
