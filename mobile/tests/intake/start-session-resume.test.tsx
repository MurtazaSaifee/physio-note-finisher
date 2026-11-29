import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({
  View: "View", Text: "Text", Pressable: "Pressable", ScrollView: "ScrollView",
  FlatList: "FlatList", TextInput: "TextInput",
  StyleSheet: { create: (s: Record<string, unknown>) => s },
}));

const timeline = vi.hoisted(() => ({ items: [] as Array<Record<string, unknown>> }));
vi.mock("../../features/patients/hooks/usePatients", () => ({
  usePatientProfile: () => ({ data: { fullName: "Ada Lovelace", dateOfBirth: "1990-01-23" } }),
  usePatientTimeline: () => ({ data: { patientId: "p1", items: timeline.items } }),
}));
vi.mock("../../features/notes/hooks/useNotes", () => ({
  useConditionTemplates: () => ({ data: { templates: [] } }),
  useManualNote: () => ({ data: { sections: { assessment: "Hamstring strain, improving.", plan: "Hip hinge drills 3x10. Review in 1 week." } } }),
}));

import { StartSessionScreen } from "../../features/intake/screens/StartSessionScreen";

async function render(onResumeDraft = vi.fn(), onStartFromLastVisit = vi.fn()) {
  let r!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    r = TestRenderer.create(
      <StartSessionScreen patientId="p1" onBack={vi.fn()} onStartBlank={vi.fn()} onStartManual={vi.fn()}
        onUseTemplate={vi.fn()} onOpenTemplateLibrary={vi.fn()} onResumeDraft={onResumeDraft} onStartFromLastVisit={onStartFromLastVisit} />,
    );
  });
  return r;
}

describe("Start session with an unfinished note", () => {
  it("offers Resume draft first and relabels the manual choice", async () => {
    timeline.items = [{ id: "s9", noteStatus: "draft", sessionDate: "2026-11-14T10:32:00.000Z" }];
    const onResume = vi.fn();
    const r = await render(onResume);
    const button = r.root.findByProps({ testID: "start-session-resume-draft-button" });
    expect(JSON.stringify(r.toJSON())).toContain("Resume draft (started");
    await act(async () => button.props.onPress());
    expect(onResume).toHaveBeenCalledWith("p1", "s9");
    expect(JSON.stringify(r.toJSON())).toContain("Start a new note instead");
  });

  it("shows no Resume button when every note is finalized", async () => {
    timeline.items = [{ id: "s1", noteStatus: "finalized", sessionDate: "2026-11-14T10:32:00.000Z" }];
    const r = await render();
    expect(r.root.findAllByProps({ testID: "start-session-resume-draft-button" })).toHaveLength(0);
  });

  it("offers Start from last visit with a Plan preview and passes the plan on", async () => {
    timeline.items = [
      { id: "s1", noteStatus: "finalized", sessionDate: "2026-11-01T10:00:00.000Z" },
      { id: "s2", noteStatus: "finalized", sessionDate: "2026-11-14T10:00:00.000Z" },
    ];
    const onStart = vi.fn();
    const r = await render(vi.fn(), onStart);
    expect(JSON.stringify(r.toJSON())).toContain("Plan: Hip hinge drills");
    await act(async () => r.root.findByProps({ testID: "start-session-from-last-visit-button" }).props.onPress());
    expect(onStart).toHaveBeenCalledWith("p1", {
      sessionId: "s2",
      sessionDate: "2026-11-14T10:00:00.000Z",
      plan: "Hip hinge drills 3x10. Review in 1 week.",
      assessment: "Hamstring strain, improving.",
    });
  });

  it("hides Start from last visit when there is no finalized visit", async () => {
    timeline.items = [{ id: "s9", noteStatus: "draft", sessionDate: "2026-11-14T10:32:00.000Z" }];
    const r = await render();
    expect(r.root.findAllByProps({ testID: "start-session-from-last-visit-button" })).toHaveLength(0);
  });
});
