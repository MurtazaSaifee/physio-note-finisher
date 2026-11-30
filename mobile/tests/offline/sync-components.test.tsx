import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({
  View: "View",
  Text: "Text",
  ActivityIndicator: "ActivityIndicator",
  Pressable: "Pressable",
  StyleSheet: {
    create: (styles: Record<string, unknown>) => styles,
  },
}));

import { SyncOverlay } from "../../features/offline/components/SyncOverlay";

vi.mock("../../features/ui/meridian/tokens", () => ({
  meridian: {
    color: {
      primary: "#007A8A",
      surface: "#FFFFFF",
      text: "#0F172A",
    },
    spacing: { sm: 8, md: 16, lg: 24, xs: 4 },
    radius: { card: 16, chip: 12 },
  },
}));

vi.mock("../../features/ui/meridian/typography", () => ({
  typography: {
    body: { fontSize: 14, lineHeight: 20 },
    label: { fontSize: 12, fontWeight: "600" },
  },
}));

function collectText(node: TestRenderer.ReactTestRendererJSON | null): string {
  if (!node) return "";
  if (Array.isArray(node)) return node.map(collectText).join("");
  if (typeof node === "string") return node;
  const children = node.children ?? [];
  return children.map((child) => (typeof child === "string" ? child : collectText(child))).join("");
}

describe("SyncOverlay", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("renders nothing when status is idle", async () => {
    let renderer: TestRenderer.ReactTestRenderer | undefined;
    await act(async () => {
      renderer = TestRenderer.create(
        React.createElement(SyncOverlay, {
          syncState: { status: "idle", pendingCount: 0 },
        }),
      );
      await Promise.resolve();
    });

    const json = renderer?.toJSON();
    expect(json).toBeNull();
  });

  it("renders a thin non-blocking bar with progress text when syncing", async () => {
    let renderer: TestRenderer.ReactTestRenderer | undefined;
    await act(async () => {
      renderer = TestRenderer.create(
        React.createElement(SyncOverlay, {
          syncState: { status: "syncing", pendingCount: 2, currentItem: 1, totalItems: 2 },
        }),
      );
      await Promise.resolve();
    });

    const text = collectText(renderer?.toJSON() ?? null);
    expect(text).toContain("Sending 2 changes");
    expect(renderer?.root.findByProps({ testID: "sync-status-bar" }).props.accessibilityLiveRegion).toBe("polite");
  });

  it("says changes are saved on the phone while offline, and offers Try now when online but waiting", async () => {
    let offline: TestRenderer.ReactTestRenderer | undefined;
    await act(async () => {
      offline = TestRenderer.create(
        React.createElement(SyncOverlay, { syncState: { status: "idle", pendingCount: 1 }, isOnline: false }),
      );
    });
    expect(collectText(offline?.toJSON() ?? null)).toContain("1 change saved on this phone. Will send when you are back online.");
    expect(offline?.root.findAllByProps({ testID: "sync-bar-retry-button" })).toHaveLength(0);

    const onRetry = vi.fn();
    let waiting: TestRenderer.ReactTestRenderer | undefined;
    await act(async () => {
      waiting = TestRenderer.create(
        React.createElement(SyncOverlay, { syncState: { status: "failed", pendingCount: 2 }, isOnline: true, onRetry }),
      );
    });
    await act(async () => waiting?.root.findByProps({ testID: "sync-bar-retry-button" }).props.onPress());
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("confirms what was sent once the queue is empty", async () => {
    let renderer: TestRenderer.ReactTestRenderer | undefined;
    await act(async () => {
      renderer = TestRenderer.create(
        React.createElement(SyncOverlay, { syncState: { status: "idle", pendingCount: 0 }, sentCount: 1 }),
      );
    });
    expect(collectText(renderer?.toJSON() ?? null)).toContain("1 change sent");
  });

  it("shows safe recovery guidance when sync fails without exposing the raw error", async () => {
    let renderer: TestRenderer.ReactTestRenderer | undefined;
    await act(async () => {
      renderer = TestRenderer.create(
        React.createElement(SyncOverlay, {
          syncState: {
            status: "failed",
            pendingCount: 1,
            lastError: "Network unreachable",
          },
        }),
      );
      await Promise.resolve();
    });

    const text = collectText(renderer?.toJSON() ?? null);
    expect(text).toContain("Waiting to send. 1 change saved on this phone.");
    expect(text).not.toContain("Network unreachable");
  });
});
