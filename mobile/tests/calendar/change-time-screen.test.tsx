import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";

process.env.TZ = "Asia/Kolkata";

vi.mock("react-native", () => ({
  View: "View",
  Text: "Text",
  TextInput: "TextInput",
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  StyleSheet: { create: (styles: Record<string, unknown>) => styles },
}));
vi.mock("@react-native-community/datetimepicker", () => ({ default: "DateTimePicker" }));

const state = vi.hoisted(() => ({
  isError: false,
  mutateAsync: vi.fn(async () => ({})),
}));

vi.mock("../../features/appointments/hooks/useAppointments.js", () => ({
  useAppointmentDetail: () => ({
    data: {
      id: "appt-1",
      patientName: "Ada Lovelace",
      scheduledAt: "2026-04-30T04:30:00.000Z", // 10:00 Kolkata
      durationMinutes: 45,
    },
  }),
  useUpdateAppointment: () => ({
    isPending: false,
    isError: state.isError,
    mutateAsync: state.mutateAsync,
  }),
}));

import { ChangeTimeScreen } from "../../features/appointments/screens/ChangeTimeScreen";

afterEach(() => {
  vi.clearAllMocks();
  state.isError = false;
});

async function render(onSaved = vi.fn()) {
  let renderer: TestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = TestRenderer.create(
      <ChangeTimeScreen appointmentId="appt-1" onBack={() => undefined} onSaved={onSaved} />,
    );
    await Promise.resolve();
  });
  if (!renderer) throw new Error("did not render");
  return renderer;
}

describe("change time screen", () => {
  it("starts on the current time and saves the new one for the same visit", async () => {
    const onSaved = vi.fn();
    const renderer = await render(onSaved);
    expect(
      renderer.root.findAll((n) => n.type === "Pressable" && n.props.testID === "change-time-time-1000-chip")[0]?.props.accessibilityState,
    ).toEqual({ selected: true });

    await act(async () => {
      renderer.root.findByProps({ testID: "change-time-time-1400-chip" }).props.onPress();
      await Promise.resolve();
    });
    await act(async () => {
      renderer.root.findByProps({ testID: "change-time-save-button" }).props.onPress();
      await Promise.resolve();
    });

    expect(state.mutateAsync).toHaveBeenCalledWith({
      appointmentId: "appt-1",
      input: { scheduledAt: "2026-04-30T14:00:00+05:30" },
    });
    expect(onSaved).toHaveBeenCalledWith("2026-04-30T14:00:00+05:30");
  });

  it("lets the physio change the duration along with the time", async () => {
    const renderer = await render();
    expect(
      renderer.root.findByProps({ testID: "change-time-duration-45-chip" }).props.accessibilityState,
    ).toEqual({ selected: true });

    await act(async () => {
      renderer.root.findByProps({ testID: "change-time-duration-60-chip" }).props.onPress();
      await Promise.resolve();
    });
    await act(async () => {
      renderer.root.findByProps({ testID: "change-time-save-button" }).props.onPress();
      await Promise.resolve();
    });

    expect(state.mutateAsync).toHaveBeenCalledWith({
      appointmentId: "appt-1",
      input: { scheduledAt: "2026-04-30T10:00:00+05:30", durationMinutes: 60 },
    });
  });

  it("says so when the change could not be saved", async () => {
    state.isError = true;
    const renderer = await render();
    expect(renderer.root.findByProps({ testID: "change-time-error" })).toBeTruthy();
  });
});
