import { describe, expect, it } from "vitest";

import { getAdaptiveLayout } from "../../features/ui/meridian/layout";

describe("getAdaptiveLayout", () => {
  it("keeps phones on the single-column, bottom-navigation layout", () => {
    expect(getAdaptiveLayout(411)).toMatchObject({ isWide: false, isTwoPane: false });
  });

  it("shows list and detail side by side on the tablet in portrait (800dp)", () => {
    const layout = getAdaptiveLayout(800);
    expect(layout).toMatchObject({ isWide: true, isTwoPane: true });
    // 720dp beside the rail: the list keeps its minimum, the detail gets the rest.
    expect(layout.listPaneWidth).toBe(300);
  });

  it("caps the list pane on the tablet in landscape (1280dp)", () => {
    expect(getAdaptiveLayout(1280)).toMatchObject({
      isWide: true,
      isTwoPane: true,
      listPaneWidth: 380,
    });
  });

  it("uses the rail without two panes on a narrow tablet window", () => {
    expect(getAdaptiveLayout(700)).toMatchObject({ isWide: true, isTwoPane: false });
  });
});
