import { describe, expect, it } from "vitest";

import {
  InvalidDbValueError,
  NOTE_STATUS_VALUES,
  PATIENT_SEX_VALUES,
  dbEnum,
  dbEnumOrNull,
  dbStringArray,
} from "../../src/data/dbValues.js";

describe("dbValues", () => {
  it("accepts a stored status that is in the allowed list", () => {
    expect(dbEnum("finalized", NOTE_STATUS_VALUES, "Session.noteStatus")).toBe("finalized");
  });

  it("rejects an unknown stored status without echoing the value", () => {
    expect(() => dbEnum("archived", NOTE_STATUS_VALUES, "Session.noteStatus")).toThrow(
      new InvalidDbValueError("Session.noteStatus"),
    );
    expect(() => dbEnum("archived", NOTE_STATUS_VALUES, "Session.noteStatus")).not.toThrow(/archived/);
  });

  it("passes null through for optional columns", () => {
    expect(dbEnumOrNull(null, PATIENT_SEX_VALUES, "Patient.sex")).toBeNull();
    expect(dbEnumOrNull("female", PATIENT_SEX_VALUES, "Patient.sex")).toBe("female");
  });

  it("reads JSON string lists and treats missing lists as empty", () => {
    expect(dbStringArray(["ankle sprain", "sports injury"], "Patient.conditionTags")).toEqual([
      "ankle sprain",
      "sports injury",
    ]);
    expect(dbStringArray(null, "Patient.conditionTags")).toEqual([]);
  });

  it("rejects JSON that is not a list of strings", () => {
    expect(() => dbStringArray({ tag: "x" }, "Patient.conditionTags")).toThrow(InvalidDbValueError);
    expect(() => dbStringArray(["ok", 3], "Patient.conditionTags")).toThrow(InvalidDbValueError);
  });
});
