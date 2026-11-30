import { describe, expect, it } from "vitest";

import { redactIdentifiers, withIdentifierRedaction } from "../../src/domain/voice/identifierRedaction.js";

describe("redactIdentifiers", () => {
  it("replaces the patient's name and phone from the record", () => {
    const text = "Ramesh Kulkarni, 45, phone 98201 34567, right shoulder pain. Mr Kulkarni paints houses.";
    expect(redactIdentifiers(text, { names: ["Ramesh Kulkarni"], phones: ["+91 9820134567"] })).toBe(
      "the patient, 45, phone [phone], right shoulder pain. the patient paints houses.",
    );
  });

  it("finds what the record can't know: other people, numbers, an address", () => {
    const text =
      "Referred by Dr. Anil Joshi at City Hospital. His wife Kavita drove him in. Aadhaar 4321 8765 2109, " +
      "ABHA number 91-2345-6789-0123, mobile +91 99876 54321, email arjun.mehta@example.com, PAN ABCDE1234F. " +
      "Lives at 14 Shivaji Nagar, Pune. Knee pain.";
    expect(redactIdentifiers(text)).toBe(
      "Referred by Dr. [name] at City Hospital. His wife [name] drove him in. Aadhaar [id number], " +
        "ABHA number [id number], mobile [phone], email [email], PAN [id number]. Lives at [address]. Knee pain.",
    );
  });

  it("keeps test names, numbers and ranges a note needs", () => {
    const text =
      "Phalen's test positive, Tinel's positive, Lachman negative, McMurray positive, Hawkins-Kennedy positive. " +
      "Flexion 0 to 110 degrees, 3 x 10 reps, pain 6/10 for 2 weeks, 28 weeks pregnant, born 1965.";
    expect(redactIdentifiers(text, { names: ["Asha Rao"] })).toBe(text);
  });

  it("keeps a test named like the patient", () => {
    const text = "Thomas reports hip pain. Thomas test tight on the right.";
    expect(redactIdentifiers(text, { names: ["Thomas Mathew"] })).toBe("the patient reports hip pain. Thomas test tight on the right.");
  });

  it("leaves text with nothing to strip alone", () => {
    expect(redactIdentifiers("Low back pain after lifting, no leg symptoms.")).toBe("Low back pain after lifting, no leg symptoms.");
  });
});

describe("withIdentifierRedaction", () => {
  it("redacts what the model sees and never passes the known identifiers on", async () => {
    const seen: unknown[] = [];
    const providers = withIdentifierRedaction({
      clinicalNoteProvider: {
        generateSoapDraft: async (input) => {
          seen.push(input);
          return { subjective: "", objective: "", assessment: "", plan: "" };
        },
      },
    });

    await providers.clinicalNoteProvider.generateSoapDraft({
      transcript: "Ramesh Kulkarni, phone 98201 34567, shoulder pain.",
      knownIdentifiers: { names: ["Ramesh Kulkarni"] },
      priorNotes: [{ subjective: "Mr Kulkarni, painter.", objective: null, assessment: "Subacromial pain.", plan: null }],
    });

    expect(seen[0]).toEqual({
      transcript: "the patient, phone [phone], shoulder pain.",
      priorNotes: [{ subjective: "the patient, painter.", objective: null, assessment: "Subacromial pain.", plan: null }],
    });
  });
});
