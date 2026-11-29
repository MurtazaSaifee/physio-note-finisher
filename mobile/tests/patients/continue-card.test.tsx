import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({
  View: "View",
  Text: "Text",
  Pressable: "Pressable",
  StyleSheet: { create: (styles: Record<string, unknown>) => styles },
}));
vi.mock("lucide-react-native", () => ({ ChevronRight: "ChevronRight" }));

const state = vi.hoisted(() => ({
  profile: { data: { fullName: "Ada Lovelace" } as { fullName: string } | undefined },
  note: { data: { noteStatus: "draft" } as { noteStatus: string } | undefined },
}));

vi.mock("../../features/patients/hooks/usePatients.js", () => ({
  usePatientProfile: () => state.profile,
}));
vi.mock("../../features/notes/hooks/useNotes.js", () => ({
  useManualNote: () => state.note,
}));

import { ContinueCard } from "../../features/patients/components/ContinueCard";

async function render(resume: { patientId: string; sessionId?: string }, handlers = {}) {
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(
      <ContinueCard
        resume={resume}
        onOpenPatient={vi.fn()}
        onOpenNote={vi.fn()}
        {...handlers}
      />,
    );
  });
  return renderer;
}

describe("Continue where you left off card", () => {
  it("returns to the patient profile with one tap", async () => {
    state.profile.data = { fullName: "Ada Lovelace" };
    const onOpenPatient = vi.fn();
    const r = await render({ patientId: "p1" }, { onOpenPatient });
    expect(JSON.stringify(r.toJSON())).toContain("Continue where you left off");
    expect(JSON.stringify(r.toJSON())).toContain("Ada Lovelace");
    await act(async () => r.root.findByProps({ testID: "patient-list-continue-card" }).props.onPress());
    expect(onOpenPatient).toHaveBeenCalledWith("p1");
  });

  it("returns to an unfinished note", async () => {
    state.profile.data = { fullName: "Ada Lovelace" };
    state.note.data = { noteStatus: "draft" };
    const onOpenNote = vi.fn();
    const r = await render({ patientId: "p1", sessionId: "s1" }, { onOpenNote });
    expect(JSON.stringify(r.toJSON())).toContain("Note in progress");
    await act(async () => r.root.findByProps({ testID: "patient-list-continue-card" }).props.onPress());
    expect(onOpenNote).toHaveBeenCalledWith("p1", "s1");
  });

  it("is hidden once the note was finalized", async () => {
    state.profile.data = { fullName: "Ada Lovelace" };
    state.note.data = { noteStatus: "finalized" };
    const r = await render({ patientId: "p1", sessionId: "s1" });
    expect(r.root.findAllByProps({ testID: "patient-list-continue-card" })).toHaveLength(0);
  });

  it("is hidden when the patient cannot be loaded", async () => {
    state.profile.data = undefined;
    const r = await render({ patientId: "p1" });
    expect(r.root.findAllByProps({ testID: "patient-list-continue-card" })).toHaveLength(0);
  });
});
