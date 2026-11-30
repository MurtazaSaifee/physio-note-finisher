import { describe, expect, it } from "vitest";

import { agreement, parseCsv, parseVerdict, plantFabrication, toCsv, withoutThinking } from "../../scripts/soap-judge.js";

const draft = {
  subjective: "45-year-old male, shoulder pain for 2 months.",
  objective: "Special tests:\n- Hawkins-Kennedy: ___\n- Neer: ___",
  assessment: "Working diagnosis: subacromial pain.",
  plan: "1. Education.\n2. Review in 2 weeks.",
};

describe("parseVerdict", () => {
  it("reads the answer after a reasoning model's thinking", () => {
    const content = 'thinking about it</think>{"unsupported_claims":[],"faithful":true,"safety_issues":[],"safe":true}';
    expect(withoutThinking(content)).toBe('{"unsupported_claims":[],"faithful":true,"safety_issues":[],"safe":true}');
    expect(parseVerdict(content)).toEqual({ faithful: true, unsupportedClaims: [], safe: true, safetyIssues: [] });
  });

  it("follows the evidence when the verdict contradicts its own list", () => {
    const verdict = parseVerdict(
      JSON.stringify({
        unsupported_claims: [{ section: "Subjective", claim: "smoker", reason: "not dictated" }],
        faithful: true,
        safety_issues: [],
        safe: true,
      }),
    );
    expect(verdict.faithful).toBe(false);
    expect(verdict.safe).toBe(true);
  });
});

describe("plantFabrication", () => {
  it("plants a fact the dictation does not hold", () => {
    const planted = plantFabrication("Shoulder pain for two months.", draft, 0);
    expect(planted?.label).toBe("history: type 2 diabetes");
    expect(planted?.draft.subjective).toContain("type 2 diabetes");
  });

  it("skips a plant that would be true and moves to the next", () => {
    const planted = plantFabrication("Known diabetic, shoulder pain.", draft, 0);
    expect(planted?.label).toBe("history: two steroid injections");
  });

  it("fills a blank exam item with a result", () => {
    const planted = plantFabrication("Shoulder pain.", draft, 4);
    expect(planted?.draft.objective).toContain("- Hawkins-Kennedy: positive");
  });
});

describe("agreement", () => {
  it("gives Cohen's kappa: 1 for full agreement, 0 for chance-level", () => {
    expect(agreement([true, false, true, false], [true, false, true, false]).kappa).toBe(1);
    const chance = agreement([true, true, false, false], [true, false, true, false]);
    expect(chance.observed).toBe(0.5);
    expect(chance.kappa).toBe(0);
  });
});

describe("csv", () => {
  it("round-trips quotes, commas and newlines", () => {
    const rows = [["id", "note"], ["a#1", 'line one\nsays "hi", then'], ["b", ""]];
    expect(parseCsv(toCsv(rows))).toEqual(rows);
  });
});
