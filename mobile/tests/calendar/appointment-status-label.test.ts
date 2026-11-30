import { describe, expect, it } from "vitest";

import { appointmentStatusLabel } from "../../features/appointments/appointmentStatusLabel";
import {
  formatClinicalDate,
  formatClinicalWeekdayDate,
} from "../../features/ui/formatClinicalDate";

describe("appointment status words", () => {
  const now = new Date("2026-04-30T12:00:00.000Z");

  it("uses one set of words and says so when a scheduled visit is already past", () => {
    expect(appointmentStatusLabel("upcoming", "2026-04-30T15:00:00.000Z", now)).toBe("Scheduled");
    expect(appointmentStatusLabel("upcoming", "2026-04-30T09:00:00.000Z", now)).toBe("Earlier today");
    expect(appointmentStatusLabel("completed", "2026-04-30T09:00:00.000Z", now)).toBe("Done");
    expect(appointmentStatusLabel("cancelled", "2026-04-30T09:00:00.000Z", now)).toBe("Cancelled");
  });
});

describe("one clinical date style", () => {
  it("never writes an ambiguous slash date", () => {
    expect(formatClinicalDate("1974-09-03")).toBe("3 Sep 1974");
    expect(formatClinicalDate("02/08/1987")).not.toContain("/");
    expect(formatClinicalWeekdayDate(new Date(2026, 10, 29))).toBe("Sun, 29 Nov");
  });
});
