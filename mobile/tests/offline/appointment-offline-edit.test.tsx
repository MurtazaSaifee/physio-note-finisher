import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import TestRenderer, { act } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useAuth } from "../../features/auth/providers/AuthProvider";
import { useUpdateAppointment } from "../../features/appointments/hooks/useAppointments";
import { resetSyncState, startSyncReplay } from "../../features/offline/services/syncService";
import { clearQueue, getQueuedChanges } from "../../features/offline/storage/queueStore";

vi.mock("../../features/auth/providers/AuthProvider.js", () => ({
  useAuth: vi.fn(),
}));

// No screen edits appointments yet, so this offline path is covered here
// rather than by a Maestro flow.
describe("appointment edit made offline", () => {
  beforeEach(() => {
    clearQueue();
    resetSyncState();
    // React Native has no global `crypto`; the queue id must come from expo-crypto.
    vi.stubGlobal("crypto", undefined);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("queues the edit with an expo-crypto id and sends it once back online", async () => {
    vi.mocked(useAuth).mockReturnValue({
      status: "authenticated",
      signIn: vi.fn(),
      applyTokens: vi.fn(),
      signOut: vi.fn(),
      restoreSession: vi.fn(),
      runProtectedAction: async () => {
        throw new TypeError("Network request failed");
      },
    });

    let mutation: ReturnType<typeof useUpdateAppointment> | undefined;
    function Harness(): null {
      mutation = useUpdateAppointment();
      return null;
    }
    const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    await act(async () => {
      TestRenderer.create(
        <QueryClientProvider client={queryClient}>
          <Harness />
        </QueryClientProvider>,
      );
    });

    const updates = { scheduledAt: "2026-12-01T04:30:00.000Z", durationMinutes: 45 };
    await act(async () => {
      await expect(
        mutation!.mutateAsync({ appointmentId: "appt-1", input: updates }),
      ).rejects.toThrow(/Network request failed/);
    });

    expect(getQueuedChanges()).toEqual([
      {
        id: "00000000-0000-4000-8000-000000000001",
        type: "appointmentEdit",
        appointmentId: "appt-1",
        updates,
        timestamp: expect.any(Number),
      },
    ]);

    const updateAppointment = vi.fn(async () => ({}));
    await startSyncReplay({
      runAuthenticatedRequest: (request) => request("access-token"),
      apis: { updateAppointment },
    });

    expect(updateAppointment).toHaveBeenCalledWith("access-token", "appt-1", updates);
    expect(getQueuedChanges()).toHaveLength(0);
  });
});
