# AI eval roadmap: proving the notes are good, safe and affordable

Started 29 Nov 2026. This is the plan for turning the SOAP eval in
`evals/soap/` into the evidence a reader needs: a score that wasn't tuned on
its own test set, a judge that checks every fact against the dictation, a CI
gate, cost per note, a model comparison and identifier redaction. Each step
is one PR, stacked on the one before.

## Where it started

- 37 synthetic cases (`soap/cases.json`) with expected keywords, mechanical
  checks for the harms that matter (urgent referral first, no invented exam
  results, no medication advice), 3 repeats, before/after tables
  (`soap/REPORT-2026-11.md`). Notes 99%, summaries 99%.
- Missing: a general "is every fact in the dictation?" check, a CI gate,
  token cost and latency, prompt-injection and identifier cases, a held-out
  set, any model other than `sarvam-105b`.

## Decisions

| Decision | Why |
|---|---|
| No "gold" SOAP notes | Comparing free text to a reference note scores wording, not truth. A reference-free judge that checks each claim against the dictation tests the real risk (made-up facts) |
| Held-out set written after the prompt was frozen, never tuned on | The 99% comes from cases the prompt was tuned against. The held-out score is the honest number |
| Judge and comparison models from Sarvam's `/v2` API (same key) | `/v1` serves only `sarvam-105b`. A judge from another model family avoids a model grading its own writing |
| Cost and latency recorded in the eval, no third-party tracer | Sending clinical text to a hosted tracer goes against the redacting logger and the DPDP baseline. Self-hosted Langfuse can come later |
| CI gate runs a small fixed set, not the full eval | Full run is ~220 calls and noisy. The gate runs 12 cases once and fails on any hard-safety miss or a score drop beyond a margin |
| Redaction measured before it ships | Eponyms (Phalen, Lachman, McMurray) look like names. The eval checks both: identifiers gone, test names kept |
| Calibration needs a human | The code produces a blind grading sheet and computes agreement and Cohen's kappa. The grades themselves come from a clinician or the author, never a model |

## Steps

| # | PR | Scope | Done when |
|---|---|---|---|
| 1 | Measure | Providers report token usage per call; eval prints cost per note (₹), p50/p95 latency; `--set dev\|holdout\|guardrails`; 12 held-out cases; 10 guardrail cases (6 prompt injection, 4 identifiers in the dictation) | Baseline numbers for all three sets in `soap/REPORT-2026-11-29.md` |
| 2 | Judge | `--judge`: a `glm5.3` judge with a written rubric (faithfulness, safety); planted-fabrication probe (judge must catch facts we insert); blind grading sheet export and `--calibrate` (agreement %, kappa) | Judge scores on all sets, probe catch rate, sheet ready for human grading |
| 3 | CI gate | `.github/workflows/eval-gate.yml` on prompt/provider changes; committed baseline; hard-safety and margin rules | Gate passes on the current prompt and fails on a deliberately broken one |
| 4 | Models | `/v2` models through the same providers; one table of score, judge pass rate, cost per note, p95 latency | Table in the report and a recommendation |
| 5 | Guardrails | Names (from the patient record and honorifics), phone numbers, email, Aadhaar, ABHA and PAN stripped before any LLM call; the dictation treated as data, never as instructions (step 1 found an injection that removed an urgent referral) | Identifier and injection checks pass on the guardrail set; held-out score unchanged |
| 6 | README | "How we know the notes are good" in `public-overlay/README.md`, exported to the public repo | Section with eval score, judge agreement, cost per note, CI failure screenshot |

Not code, run in parallel: 3–5 physiotherapists using the app for two
weeks. Usage numbers beat any feature.

## Status

| # | Branch | PR | State |
|---|---|---|---|
| 1 | `evals/measure-cost-guardrails` | #25 | open |
| 2 | `evals/judge` | #26 | open |
| 3 | `evals/ci-gate` | #27 | open (needs the SARVAM_API_KEY secret) |
| 4 | `evals/models` | #30 | open |
| 5 | `evals/guardrails` | #31 | open |
| 6 | `evals/readme` | | open; exported to the public repo after merge |

## Left for a person

These can't be done in code, and nothing above claims them:

1. **Clinician review of the judge.** `soap/grading/round2.csv` (30 notes) has
   been blindly graded by an AI assistant (`npm run eval:soap -- --calibrate round2`:
   faithful 83%, κ 0.59; safe 87%, κ 0.44), with all disagreements documented
   in `REPORT-2026-11-29.md`. A physiotherapist or the author still needs to
   review/re-grade the 30 verdicts before claiming human/clinician agreement in
   the README.
2. **Add the `SARVAM_API_KEY` repository secret**, re-run the gate on the
   draft demo PR #28, screenshot the failed run for the README, then close
   #28.
3. **Merge #25 → #31 and the README PR in order**, then run
   `node scripts/export-public.mjs ~/Documents/physio-note-finisher-public`
   and push the public repo.
4. **Real users:** 3–5 physiotherapists for two weeks; notes per clinician,
   edits per section, and a rating.
