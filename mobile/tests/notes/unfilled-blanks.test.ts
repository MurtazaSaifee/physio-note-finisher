import { describe, expect, it } from "vitest";

import { countUnfilledBlanks } from "../../features/notes/screens/ManualSoapComposerScreen";

describe("countUnfilledBlanks", () => {
  it("counts lines that still hold a ___ blank", () => {
    expect(
      countUnfilledBlanks({
        subjective: "Pain 6/10",
        objective: "- Grip (kg): ___\n- Cozen's test: positive\n- PRTEE: ___",
        assessment: "",
        plan: "Review in 1 week",
      }),
    ).toBe(2);
  });
});
