import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import { describe, expect, it, vi } from "vitest";

import { runBackGuard, useBackGuard } from "../../features/ui/backGuard";

function Screen({ guard }: { guard: (() => boolean) | null }) {
  useBackGuard(guard);
  return null;
}

describe("back guard", () => {
  it("lets a screen with unsaved edits handle Android Back, and stops once it unmounts", async () => {
    expect(runBackGuard()).toBe(false);
    const guard = vi.fn(() => true);
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(<Screen guard={guard} />);
    });
    expect(runBackGuard()).toBe(true);
    expect(guard).toHaveBeenCalledTimes(1);
    await act(async () => renderer.unmount());
    expect(runBackGuard()).toBe(false);
  });
});
