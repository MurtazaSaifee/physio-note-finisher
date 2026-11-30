import { describe, expect, it } from "vitest";

import { countUnfilledBlanks } from "../../src/domain/notes/noteService.js";

describe("countUnfilledBlanks", () => {
  it("counts each checklist line that still has a ___ blank", () => {
    const objective = "Range of motion\n- Wrist extension (deg) R/L: ___ / ___\n- Grip (kg): 18\n- Cozen's test: ___";
    expect(countUnfilledBlanks(["Pain 6/10", objective, null, undefined])).toBe(2);
  });

  it("is zero once every item is filled in or deleted", () => {
    expect(countUnfilledBlanks(["Pain 6/10", "- Grip (kg): 18", "Working diagnosis: LET", "Review in 1 week"])).toBe(0);
  });
});
