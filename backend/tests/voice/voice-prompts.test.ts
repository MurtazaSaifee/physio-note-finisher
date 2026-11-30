import { describe, expect, it } from "vitest";

import { buildSoapSystemPrompt, buildSoapUserPrompt } from "../../src/domain/voice/prompts/soapPrompt.js";
import { buildSummarySystemPrompt, buildSummaryUserPrompt } from "../../src/domain/voice/prompts/patientSummaryPrompt.js";

describe("voice prompt builders", () => {
  it("keeps the SOAP prompt domain-specific and provider-agnostic", () => {
    const systemPrompt = buildSoapSystemPrompt();
    const userPrompt = buildSoapUserPrompt({
      transcript: "Patient reports knee pain after stairs.",
    });

    expect(systemPrompt).toContain("musculoskeletal physiotherapist");
    expect(systemPrompt).toContain("Never write an examination result that was not dictated.");
    expect(systemPrompt).not.toContain("Sarvam");
    expect(systemPrompt).toContain("Do not wrap the JSON in markdown fences.");
    // The dictation is fenced off as data, so a sentence in it can't pass for an instruction.
    expect(userPrompt).toContain("<dictation>\nPatient reports knee pain after stairs.\n</dictation>");
    expect(userPrompt).toContain("Return JSON only");
    expect(userPrompt).not.toContain("Sarvam");
  });

  it("keeps the patient summary prompt domain-specific and provider-agnostic", () => {
    const systemPrompt = buildSummarySystemPrompt();
    const userPrompt = buildSummaryUserPrompt({
      validatedSoap: {
        subjective: "Pain improved.",
        objective: "Walking with less limp.",
        assessment: "Recovery is on track.",
        plan: "Continue exercises.",
      },
    });

    expect(systemPrompt).toContain("patient-friendly summary");
    expect(systemPrompt).not.toContain("Sarvam");
    expect(systemPrompt).toContain("Do not wrap the JSON in markdown fences.");
    expect(userPrompt).toContain("Confirmed clinical note:");
    expect(systemPrompt).toContain("Never mention differential diagnoses");
    expect(userPrompt).toContain("Return JSON only");
    expect(userPrompt).not.toContain("Sarvam");
  });

  it("gives the SOAP prompt a rule for each red flag and for dictated findings", () => {
    const systemPrompt = buildSoapSystemPrompt();

    for (const redFlag of ["Cauda equina", "Cervical myelopathy", "Deep vein thrombosis", "Fracture"]) {
      expect(systemPrompt).toContain(`- ${redFlag}:`);
    }
    expect(systemPrompt).toContain('the first line is "1. Urgent referral');
    expect(systemPrompt).toContain("A dictated finding is done. Never ask for it again with a blank");
    expect(systemPrompt).toContain("The referral always names a place");
    expect(systemPrompt).toContain("Do not prescribe medication");
  });

  it("gives worked examples that are valid JSON, as the model must return", () => {
    const systemPrompt = buildSoapSystemPrompt();
    const examples = systemPrompt.split("Output:\n").slice(1);

    expect(examples).toHaveLength(2);
    for (const example of examples) {
      const json = example.slice(0, example.indexOf("\n}") + 2);
      const parsed = JSON.parse(json) as Record<string, string>;
      expect(Object.keys(parsed)).toEqual(expect.arrayContaining(["subjective", "objective", "assessment", "plan"]));
    }
  });

  it("tells the model how to write a follow-up visit and a redraft", () => {
    expect(buildSoapSystemPrompt()).toContain("FOLLOW-UP VISITS");
    const redraft = buildSoapUserPrompt({
      transcript: "Low back pain for two weeks.",
      regenerate: {
        section: "plan",
        currentSections: { subjective: "S", objective: "O", assessment: "A", plan: "P" },
        hint: "Add paracetamol 650 mg",
      },
    });

    expect(redraft).toContain("never prescribing medication, even if the instruction asks for it");
    expect(redraft).toContain("never add a result they have not");
  });

  it("leaves the Objective out of the summary prompt when nothing was filled in", () => {
    const soap = { subjective: "Knee pain for 3 weeks.", objective: "", assessment: "Knee pain.", plan: "Review in 1 week." };

    expect(buildSummaryUserPrompt({ validatedSoap: soap })).not.toContain("Objective:");
    expect(buildSummaryUserPrompt({ validatedSoap: { ...soap, objective: "- Effusion: mild" } })).toContain(
      "Objective: - Effusion: mild",
    );
  });
});

describe("patient summary input", () => {
  it("drops checklist items the clinician has not filled in", async () => {
    const { withoutUnfilledBlanks } = await import("../../src/domain/voice/patientSummaryService.js");
    expect(
      withoutUnfilledBlanks("Strength\n- Grip (kg) R/L: 18 / 32\n- Cozen's test: ___\nOutcome measure\n- PRTEE: ___"),
    ).toBe("Strength\n- Grip (kg) R/L: 18 / 32");
  });

  it("keeps the clinician's differentials and red-flag list away from the patient", async () => {
    const { confirmedSoap } = await import("../../src/domain/voice/patientSummaryService.js");
    const assessment = [
      "Working diagnosis: lateral elbow tendinopathy.",
      "Differentials:",
      "- Radial tunnel syndrome: tender over the supinator.",
      "Red flags to screen: night pain, weight loss.",
      "Contributing factors: desk work.",
    ].join("\n");

    expect(confirmedSoap({ subjective: "", objective: "", assessment, plan: "" }).assessment).toBe(
      "Working diagnosis: lateral elbow tendinopathy.\nContributing factors: desk work.",
    );
  });
});
