import { describe, expect, it, vi } from "vitest";

import { ageOn, regenerateSoapSection } from "../../src/domain/voice/soapGenerationService.js";
import type { ClinicalNoteProvider } from "../../src/domain/voice/providers/providerTypes.js";

describe("soapGenerationService.regenerateSoapSection", () => {
  it("updates only the targeted section and preserves all others", async () => {
    const sections = {
      subjective: "Pain reduced to 3/10 with morning stiffness.",
      objective: "Knee flexion improved from 90 to 110 degrees.",
      assessment: "Progressing well with loading tolerance.",
      plan: "Continue progressive strengthening and review in 1 week.",
    } as const;

    const regenerated = await regenerateSoapSection({
      clinicId: "clinic-1",
      patientId: "patient-1",
      transcriptText: "Patient can climb stairs with mild discomfort.",
      targetSection: "plan",
      currentSections: sections,
      hint: "Add specific home exercise progression.",
    });

    expect(regenerated.sections.subjective).toBe(sections.subjective);
    expect(regenerated.sections.objective).toBe(sections.objective);
    expect(regenerated.sections.assessment).toBe(sections.assessment);
    expect(regenerated.sections.plan).toContain("home exercise");
  });

  it("allows regeneration when non-target sections are still empty", async () => {
    const regenerated = await regenerateSoapSection({
      clinicId: "clinic-1",
      patientId: "patient-1",
      transcriptText: "Patient reports lower pain with activity pacing.",
      targetSection: "assessment",
      currentSections: {
        subjective: "",
        objective: "",
        assessment: "",
        plan: "",
      },
    });

    expect(regenerated.sections.subjective).toBe("");
    expect(regenerated.sections.objective).toBe("");
    expect(regenerated.sections.plan).toBe("");
    expect(regenerated.sections.assessment.length).toBeGreaterThan(0);
  });
});

describe("regenerateSoapSection with a clinical note provider", () => {
  it("asks the model for that section and keeps the clinician's other sections", async () => {
    const currentSections = {
      subjective: "Lateral elbow pain for 6 weeks.",
      objective: "- Pain-free grip (kg) R/L: 18 / 32",
      assessment: "Working diagnosis: lateral elbow tendinopathy.",
      plan: "Review in 1 week.",
    };
    const provider: ClinicalNoteProvider = {
      generateSoapDraft: vi.fn().mockResolvedValue({
        subjective: "model rewrote this",
        objective: "model rewrote this",
        assessment: "model rewrote this",
        plan: "1. Isometric wrist extension 5 x 45 s daily.\n2. Review in 2 weeks.",
      }),
    };

    const result = await regenerateSoapSection({
      clinicId: "clinic-1",
      patientId: "patient-1",
      userId: "user-1",
      transcriptText: "Lateral elbow pain for 6 weeks.",
      targetSection: "plan",
      currentSections,
      hint: "Add dosed exercises.",
      provider,
    });

    expect(provider.generateSoapDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        regenerate: { section: "plan", currentSections, hint: "Add dosed exercises." },
      }),
    );
    expect(result.sections).toEqual({
      ...currentSections,
      plan: "1. Isometric wrist extension 5 x 45 s daily.\n2. Review in 2 weeks.",
    });
  });
});

describe("ageOn", () => {
  it("counts a birthday only once it has passed", () => {
    const born = new Date("1974-03-15T00:00:00Z");
    expect(ageOn(born, new Date("2026-03-14T12:00:00Z"))).toBe(51);
    expect(ageOn(born, new Date("2026-03-15T00:00:00Z"))).toBe(52);
  });
});
