# Architecture

One codebase, two runtimes. `APP_ENV=local` runs everything on a laptop with no
cloud account and no API keys. `APP_ENV=staging|production` swaps the same
interfaces for AWS services. The domain code doesn't know which one it is on.

## Components

| Path | What it is |
| --- | --- |
| `mobile/` | React Native 0.88 + Expo (SDK 58) Android app for phones and tablets: TanStack Query, React Hook Form, Zod, Expo Audio, Expo SecureStore |
| `backend/src/api` | Fastify 5 routes, auth and clinic-scoping middleware, rate limits |
| `backend/src/domain` | Auth, patients, sessions, notes, voice pipeline, exports, audit, calendar |
| `backend/src/infrastructure` | Storage (S3 ↔ filesystem) and job dispatch (worker Lambda ↔ SQS ↔ inline) adapters |
| `backend/src/lambda` | Lambda entry points for the API and the worker |
| `backend/src/workers` | Voice, export, reminder and calendar stage handlers |
| `backend/prisma` | Schema, PostgreSQL and Aurora DSQL migrations, synthetic seed |
| `shared/contracts` | Zod request/response contracts used by both app and API |

## Local runtime (`APP_ENV=local`)

```mermaid
flowchart LR
  App["Android app"] -->|"JWT + x-clinic-id"| API["Fastify API"]
  API --> DB[("PostgreSQL 16<br/>Docker")]
  API --> FS["Filesystem storage<br/>backend/tmp"]
  API --> Inline["Inline stage queue<br/>(same process)"]
  Inline --> Providers{"SARVAM_API_KEY set?"}
  Providers -->|"no"| Demo["Deterministic demo<br/>STT · SOAP · summary"]
  Providers -->|"yes"| Sarvam["Sarvam API"]
  API --> Console["OTP codes → console"]
```

## Cloud runtime (`APP_ENV=staging|production`)

Serverless on AWS, provisioned with Terraform. Nothing runs (or is billed for
compute) while no one is using the app.

```mermaid
flowchart LR
  App["Android app"] -->|"HTTPS"| GW["API Gateway<br/>(HTTP API, TLS)"]
  GW --> API["API Lambda<br/>(Fastify)"]
  App -->|"presigned PUT"| S3[("S3")]
  API --> DB[("Aurora DSQL<br/>IAM auth, no passwords")]
  API -->|"async invoke<br/>(job pointer)"| Worker["Worker Lambda"]
  Sched["EventBridge Scheduler<br/>audio retention · reminders"] --> Worker
  Worker -.->|"after retries"| DLQ["Failed-jobs queue<br/>+ alarm"]
  Worker --> S3
  Worker --> Sarvam["Sarvam API"]
  Worker --> DB
  API --> SES["SES (email OTP)"]
  API -.->|"cold start"| SSM["SSM Parameter Store<br/>(secrets)"]
```

- **Jobs.** The API sends the worker only a pointer (job type and id); the
  worker reads everything else from the database. Lambda queues the event,
  retries it, and puts it on the failed-jobs queue (which raises an alarm) when
  retries run out
  ([`jobDispatch.ts`](../backend/src/infrastructure/jobs/jobDispatch.ts)).
  A worker claims a voice stage before it works on it and keeps renewing the
  claim. A retry takes over once the claim runs out, so a killed worker does not
  strand the job, while a duplicate message is ignored. A failed attempt goes
  back to the queue, and the third marks the job failed so the clinician can
  retry it
  ([`voiceStageClaim.ts`](../backend/src/domain/voice/voiceStageClaim.ts)).
  A long-running worker reading SQS queues is still supported
  (`JOB_DISPATCH=sqs`, [`entry/worker.ts`](../backend/src/entry/worker.ts)), but
  there an ordinary error marks a voice job failed on the first attempt.
- **Database.** Each connection signs a short-lived IAM token, and the pool
  replaces connections that a frozen Lambda may have left stale
  ([`dsqlPool.ts`](../backend/src/data/dsqlPool.ts)). Migrations are
  forward-only and run before new code ships, so a rollback only moves code.
- **Secrets** come from SSM Parameter Store when a Lambda starts; nothing
  secret is in the code or the deploy bundle.
- **Deploys.** A build job with no cloud access installs and bundles; a separate
  deploy job, which never runs npm install scripts, migrates, ships the worker
  then the API, smoke-tests the health endpoints and rolls back on failure.
- **Account safety.** CloudTrail, alarms on risky account changes, GuardDuty,
  AWS Backup for the database, and a monthly budget alert.

`backend/src/server.ts` picks the adapters once, at startup:

```text
APP_ENV=local        → filesystem storage, inline stage queue, local voice providers, console OTP
APP_ENV=staging|prod → S3, worker Lambda (or SQS + worker), Sarvam providers, SES OTP, SSM secrets
```

Staging and production refuse to start unless `NODE_ENV` matches, HTTPS is
enforced and real secrets are present, so a misconfigured server can't fall back to
the local adapters.

## A voice recap, end to end

```mermaid
sequenceDiagram
  actor Clinician
  participant App as Android app
  participant API as Fastify API
  participant DB as PostgreSQL
  participant Store as Storage
  participant Q as Stage queue
  participant AI as STT / LLM provider

  Clinician->>App: Confirm patient consent, record recap
  App->>API: POST /voice/consents
  App->>API: POST /voice/uploads
  API->>DB: Check active consent
  API-->>App: Upload target (API path locally, presigned S3 URL in cloud)
  App->>Store: PUT audio
  App->>API: POST /voice/uploads/:id/complete
  API->>Q: Enqueue transcription (idempotent per upload)
  Q->>AI: Transcribe
  Q->>DB: Transcript, job status
  App->>API: Review and edit transcript
  App->>API: POST /voice/soap/generate, /voice/summary/generate
  API->>AI: Draft SOAP sections and patient summary
  API-->>App: Editable drafts
  Clinician->>App: Edit, finalize, export
  App->>API: POST note/finalize, export-records
  API->>Q: Render PDF
```

## Trust boundaries

- **Identity.** Access tokens are short-lived HS256 JWTs (algorithm pinned on
  verify). Refresh tokens rotate on every use and are stored hashed. Replaying a
  rotated refresh token revokes all of that user's sessions
  ([`routes/auth.ts`](../backend/src/api/routes/auth.ts),
  [`tokenService.ts`](../backend/src/domain/auth/tokenService.ts)).
- **Tenancy.** Every clinic id in params, query or body must equal the one in the
  token ([`authorizeClinic.ts`](../backend/src/api/middleware/authorizeClinic.ts)).
- **Storage.** Keys are normalized and resolved before the `clinics/<clinicId>/`
  prefix is checked, so encoded `..` segments can't cross clinics
  ([`s3Client.ts`](../backend/src/infrastructure/s3/s3Client.ts),
  [`routes/storage.ts`](../backend/src/api/routes/storage.ts)).
- **Consent.** Audio upload, transcription and every AI draft require an active
  patient AI-processing consent
  ([`requirePatientAiConsent.ts`](../backend/src/api/middleware/requirePatientAiConsent.ts)).
- **Errors and logs.** 5xx bodies are generic. The structured logger redacts
  passwords, tokens, patient identifiers, clinical text and storage URLs before
  anything is written
  ([`logger.ts`](../backend/src/observability/logger.ts)).
- **Device.** Refresh tokens, offline drafts and queued mutations live in Expo
  SecureStore. Android backup rules exclude them and exported documents.

## Offline behaviour

Manual note edits never block on the network. Drafts and queued mutations are
written to SecureStore (chunked, indexed before the payload is written so logout
can find partial writes) and replayed when connectivity returns
([`queueStore.ts`](../mobile/features/offline/storage/queueStore.ts),
[`syncService.ts`](../mobile/features/offline/services/syncService.ts)). Failed
mutations go to a capped dead-letter list that expires after 30 days. Voice and AI
features need a connection.
