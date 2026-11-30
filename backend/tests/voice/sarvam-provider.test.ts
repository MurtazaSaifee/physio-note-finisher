import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ProviderError } from "../../src/domain/voice/providers/providerErrors.js";
import { readUsage } from "../../src/domain/voice/providers/sarvamApi.js";
import type {
  SttProvider,
  ClinicalNoteProvider,
  PatientSummaryProvider,
} from "../../src/domain/voice/providers/providerTypes.js";
import { createSarvamSttProvider } from "../../src/domain/voice/providers/sarvamSttProvider.js";
import {
  createSarvamClinicalNoteProvider,
  dropEmptyLabelledLines,
  withinTwelveWeeksOfSurgery,
  withoutEarlyPostOpSpecialTests,
  withUrgentScreenOnly,
  withUrgentReferralFirst,
  withoutUndictatedResults,
  withSidesLabelled,
  withReferredScreenSeparate,
  withoutDiscouragedTests,
  withDictatedFindings,
  withoutRepeatedFindings,
  withoutUntranslatedHindi,
} from "../../src/domain/voice/providers/sarvamClinicalNoteProvider.js";
import {
  createSarvamPatientSummaryProvider,
  withoutUnrecordedFindings,
} from "../../src/domain/voice/providers/sarvamPatientSummaryProvider.js";

const MOCK_API_KEY = "sarvam-test-key-123";

describe("providerTypes", () => {
  it("exports SttProvider, ClinicalNoteProvider, and PatientSummaryProvider", () => {
    // Type-level check: the imports above compile. Verify runtime shapes exist.
    const sttProvider = createSarvamSttProvider(MOCK_API_KEY);
    const clinicalProvider = createSarvamClinicalNoteProvider(MOCK_API_KEY);
    const summaryProvider = createSarvamPatientSummaryProvider(MOCK_API_KEY);

    expect(sttProvider).toBeDefined();
    expect(typeof sttProvider.transcribe).toBe("function");

    expect(clinicalProvider).toBeDefined();
    expect(typeof clinicalProvider.generateSoapDraft).toBe("function");

    expect(summaryProvider).toBeDefined();
    expect(typeof summaryProvider.generatePatientSummary).toBe("function");
  });
});

describe("SarvamClinicalNoteProvider", () => {
  let provider: ClinicalNoteProvider;
  let fetchSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    provider = createSarvamClinicalNoteProvider(MOCK_API_KEY);
    fetchSpy = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          id: "chatcmpl-123",
          object: "chat.completion",
          created: 1700000000,
          model: "sarvam-105b",
          choices: [
            {
              index: 0,
              message: {
                role: "assistant",
                content: JSON.stringify({ subjective: "test", objective: "test", assessment: "test", plan: "test" }),
              },
              finish_reason: "stop",
            },
          ],
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal("fetch", fetchSpy);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("uses sarvam-105b model with temperature between 0 and 0.2", async () => {
    await provider.generateSoapDraft({
      transcript: "Patient reports shoulder pain",
      patientDemographics: { age: 35, sex: "M" },
      priorNotes: [],
    });

    // Verify the fetch was called with sarvam-105b and appropriate temperature
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit | undefined];
    expect(url).toBe("https://api.sarvam.ai/v1/chat/completions");

    const body = JSON.parse(init?.body as string);
    expect(body.model).toBe("sarvam-105b");
    expect(body.temperature).toBeGreaterThanOrEqual(0);
    expect(body.temperature).toBeLessThanOrEqual(0.2);
    expect(body.stream).toBe(false);
    expect(body.response_format).toMatchObject({
      type: "json_schema",
      json_schema: {
        name: "soap_note_draft",
        strict: true,
      },
    });
    expect(body.reasoning_effort).toBeNull();
    expect((init?.headers as Record<string, string>)["api-subscription-key"]).toBe(MOCK_API_KEY);
    expect((init?.headers as Record<string, string>).Authorization).toBeUndefined();
  });

  it("honors configured model overrides in the SOAP request body", async () => {
    provider = createSarvamClinicalNoteProvider(MOCK_API_KEY, { model: "custom-soap-model" });

    await provider.generateSoapDraft({
      transcript: "Patient reports shoulder pain",
      patientDemographics: { age: 35, sex: "M" },
      priorNotes: [],
    });

    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit | undefined];
    const body = JSON.parse(init?.body as string);
    expect(body.model).toBe("custom-soap-model");
  });

  it("reports the tokens of every model call, retries included", async () => {
    const objective = "Observation:\n- Posture: ___\n- Gait: ___";
    fetchSpy.mockImplementation(async () =>
      new Response(
        JSON.stringify({
          id: "chatcmpl-1",
          choices: [{ message: { content: JSON.stringify({ subjective: "s", objective, assessment: "a", plan: "p" }) } }],
          usage: { prompt_tokens: 1200, completion_tokens: 300, total_tokens: 1500, prompt_tokens_details: { cached_tokens: 1000 } },
        }),
        { status: 200 },
      ));
    const usage: unknown[] = [];
    provider = createSarvamClinicalNoteProvider(MOCK_API_KEY, { onUsage: (call) => usage.push(call) });

    // A two-item Objective is asked for once more, so two calls are reported.
    await provider.generateSoapDraft({ transcript: "Knee pain" });

    expect(usage).toHaveLength(2);
    expect(usage[0]).toMatchObject({ model: "sarvam-105b", promptTokens: 1200, completionTokens: 300, cachedTokens: 1000 });
  });
});

describe("Sarvam /v2 models", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("posts to the configured URL and reads the answer after a model's </think>", async () => {
    const objective = ["- Hip flexion (deg) R/L: ___ / ___", "- Hip IR (deg) R/L: ___ / ___", "- FADIR: ___", "- FABER: ___", "- Gait: ___"].join("\n");
    const fetchSpy = vi.fn(async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: `planning the note</think>${JSON.stringify({ subjective: "Hip pain.", objective, assessment: "a", plan: "p" })}` } }],
        }),
        { status: 200 },
      ));
    vi.stubGlobal("fetch", fetchSpy);
    const provider = createSarvamClinicalNoteProvider(MOCK_API_KEY, {
      model: "glm5.3-flash",
      chatUrl: "https://api.sarvam.ai/v2/chat/completions",
      reasoningEffort: "low",
    });

    const draft = await provider.generateSoapDraft({ transcript: "Hip pain" });

    const [url, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.sarvam.ai/v2/chat/completions");
    expect(JSON.parse(init.body as string)).toMatchObject({ model: "glm5.3-flash", reasoning_effort: "low" });
    expect(draft.subjective).toBe("Hip pain.");
  });
});

describe("readUsage", () => {
  it("reads OpenAI-style usage, and returns null when the provider leaves it out", () => {
    expect(readUsage({ usage: { prompt_tokens: 10, completion_tokens: 5 } }, "m", 42)).toEqual({
      model: "m",
      promptTokens: 10,
      completionTokens: 5,
      cachedTokens: 0,
      ms: 42,
    });
    expect(readUsage({ usage: null }, "m", 1)).toBeNull();
    expect(readUsage({}, "m", 1)).toBeNull();
  });
});

describe("SarvamPatientSummaryProvider", () => {
  let provider: PatientSummaryProvider;
  let fetchSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    provider = createSarvamPatientSummaryProvider(MOCK_API_KEY);
    fetchSpy = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          id: "chatcmpl-summary-123",
          object: "chat.completion",
          created: 1700000000,
          model: "sarvam-105b",
          choices: [
            {
              index: 0,
              message: {
                role: "assistant",
                content: JSON.stringify({
                  message: "You are improving well. Continue the prescribed exercises.",
                  safetyNote: null,
                  followUp: "Follow up next week if pain persists.",
                }),
              },
              finish_reason: "stop",
            },
          ],
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal("fetch", fetchSpy);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("uses the preferred Sarvam API key header for patient summary generation", async () => {
    await provider.generatePatientSummary({
      validatedSoap: {
        subjective: "Pain improved.",
        objective: "Walking with less limp.",
        assessment: "Recovery is on track.",
        plan: "Continue exercises.",
      },
      patientLanguagePreference: "en-IN",
      clinicTonePreference: "Warm and encouraging",
    });

    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit | undefined];
    expect(url).toBe("https://api.sarvam.ai/v1/chat/completions");

    const body = JSON.parse(init?.body as string);
    expect(body.model).toBe("sarvam-105b");
    expect(body.temperature).toBeGreaterThanOrEqual(0);
    expect(body.temperature).toBeLessThanOrEqual(0.2);
    expect(body.stream).toBe(false);
    expect(body.response_format).toMatchObject({
      type: "json_schema",
      json_schema: {
        name: "patient_summary_draft",
        strict: true,
      },
    });
    expect(body.reasoning_effort).toBeNull();
    expect((init?.headers as Record<string, string>)["api-subscription-key"]).toBe(MOCK_API_KEY);
    expect((init?.headers as Record<string, string>).Authorization).toBeUndefined();
  });
});

describe("SarvamSttProvider", () => {
  let sttProvider: SttProvider;
  let fetchSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    sttProvider = createSarvamSttProvider(MOCK_API_KEY);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("uses the REST STT endpoint for short non-diarized recordings", async () => {
    fetchSpy = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          request_id: "req-rest-123",
          transcript: "Short recap transcript.",
          language_code: "en-IN",
          language_probability: null,
          timestamps: {
            words: ["Short recap", "transcript."],
            start_time_seconds: [0, 0.8],
            end_time_seconds: [0.7, 1.5],
          },
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal("fetch", fetchSpy);

    const result = await sttProvider.transcribe(Buffer.from("mock-audio"), {
      languageCode: "en-IN",
      mode: "transcribe",
      audioDurationSeconds: 20,
    });

    const [requestUrl, requestInit] = fetchSpy.mock.calls[0] as [string, RequestInit | undefined];
    expect(requestUrl).toBe("https://api.sarvam.ai/speech-to-text");
    expect((requestInit?.headers as Record<string, string>)["api-subscription-key"]).toBe(MOCK_API_KEY);

    const requestBody = requestInit?.body;
    expect(requestBody).toBeInstanceOf(FormData);
    const formData = requestBody as FormData;
    expect(formData.get("model")).toBe("saaras:v4");
    expect(formData.get("mode")).toBe("transcribe");
    expect(formData.get("language_code")).toBe("en-IN");
    expect(formData.get("with_timestamps")).toBe("true");
    const uploadedFile = formData.get("file");
    expect(uploadedFile).toBeInstanceOf(File);
    expect((uploadedFile as File).name).toBe("audio.m4a");
    expect((uploadedFile as File).type).toBe("audio/mp4");

    expect(result).toMatchObject({
      requestId: "req-rest-123",
      transcript: "Short recap transcript.",
      languageCode: "en-IN",
      languageProbability: null,
    });
    expect(result.segments).toEqual([
      {
        startTimeSeconds: 0,
        endTimeSeconds: 0.7,
        text: "Short recap",
      },
      {
        startTimeSeconds: 0.8,
        endTimeSeconds: 1.5,
        text: "transcript.",
      },
    ]);
  });

  it("uses the batch STT endpoint for long non-diarized recordings", async () => {
    let statusCalls = 0;
    fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? "GET";

      if (url === "https://api.sarvam.ai/speech-to-text/job/v1" && method === "POST") {
        return new Response(
          JSON.stringify({
            job_id: "job-abc-123",
            job_state: "Accepted",
            storage_container_type: "Azure",
            job_parameters: {},
          }),
          { status: 202 },
        );
      }

      if (url === "https://api.sarvam.ai/speech-to-text/job/v1/upload-files" && method === "POST") {
        return new Response(
          JSON.stringify({
            job_id: "job-abc-123",
            job_state: "Accepted",
            storage_container_type: "Azure",
            upload_urls: {
              "audio.m4a": {
                file_url: "https://upload.example/audio.m4a",
              },
            },
          }),
          { status: 200 },
        );
      }

      if (url === "https://upload.example/audio.m4a" && method === "PUT") {
        return new Response(null, { status: 201 });
      }

      if (url === "https://api.sarvam.ai/speech-to-text/job/v1/job-abc-123/start" && method === "POST") {
        return new Response(
          JSON.stringify({
            job_id: "job-abc-123",
            job_state: "Pending",
            storage_container_type: "Azure",
          }),
          { status: 200 },
        );
      }

      if (url === "https://api.sarvam.ai/speech-to-text/job/v1/job-abc-123/status" && method === "GET") {
        statusCalls += 1;
        const payload = statusCalls === 1
          ? {
              job_id: "job-abc-123",
              job_state: "Running",
              storage_container_type: "Azure",
            }
          : {
              job_id: "job-abc-123",
              job_state: "Completed",
              storage_container_type: "Azure",
              job_details: [
                {
                  state: "Success",
                  inputs: [{ file_name: "audio.m4a", file_id: "input-0" }],
                  outputs: [{ file_name: "0.json", file_id: "output-0" }],
                  error_message: null,
                  exception_name: null,
                },
              ],
            };
        return new Response(
          JSON.stringify(payload),
          { status: 200 },
        );
      }

      if (url === "https://api.sarvam.ai/speech-to-text/job/v1/download-files" && method === "POST") {
        return new Response(
          JSON.stringify({
            job_id: "job-abc-123",
            job_state: "Completed",
            storage_container_type: "Azure",
            download_urls: {
              "0.json": {
                file_url: "https://download.example/0.json",
              },
            },
          }),
          { status: 200 },
        );
      }

      if (url === "https://download.example/0.json" && method === "GET") {
        return new Response(
          JSON.stringify({
            request_id: "req-xyz-456",
            transcript: "Hello, I have knee pain.",
            language_code: "en-IN",
            language_probability: 0.98,
            timestamps: {
              chunks: ["Hello,", "I have knee pain."],
              start_time_seconds: [0.01, 0.8],
              end_time_seconds: [0.5, 2.2],
            },
            diarized_transcript: {
              entries: [
                {
                  transcript: "Hello,",
                  start_time_seconds: 0.01,
                  end_time_seconds: 0.5,
                  speaker_id: "0",
                },
                {
                  transcript: "I have knee pain.",
                  start_time_seconds: 0.8,
                  end_time_seconds: 2.2,
                  speaker_id: "1",
                },
              ],
            },
          }),
          { status: 200 },
        );
      }

      return new Response(
        JSON.stringify({
          error: {
            code: "not_found_error",
            message: `Unexpected ${method} ${url}`,
          },
        }),
        { status: 404 },
      );
    });
    vi.stubGlobal("fetch", fetchSpy);

    const transcribePromise = sttProvider.transcribe(Buffer.from("mock-audio"), {
      languageCode: "en-IN",
      mode: "transcribe",
      audioDurationSeconds: 25,
    });

    await vi.advanceTimersByTimeAsync(5000);
    await vi.runAllTimersAsync();
    const result = await transcribePromise;

    const [createUrl, createInit] = fetchSpy.mock.calls[0] as [string, RequestInit | undefined];
    expect(createUrl).toBe("https://api.sarvam.ai/speech-to-text/job/v1");
    expect((createInit?.headers as Record<string, string>)["api-subscription-key"]).toBe(MOCK_API_KEY);

    const createBody = JSON.parse(createInit?.body as string);
    expect(createBody).toMatchObject({
      job_parameters: {
        model: "saaras:v4",
        mode: "transcribe",
        language_code: "en-IN",
        with_timestamps: true,
      },
    });

    expect(fetchSpy.mock.calls.some(([url]) => String(url).includes("/upload-files"))).toBe(true);
    expect(fetchSpy.mock.calls.some(([url]) => String(url).includes("/download-files"))).toBe(true);

    const uploadCall = fetchSpy.mock.calls.find(([url]) => String(url) === "https://upload.example/audio.m4a");
    expect(uploadCall).toBeDefined();
    expect((uploadCall?.[1]?.headers as Record<string, string>)["x-ms-blob-type"]).toBe("BlockBlob");
    expect((uploadCall?.[1]?.headers as Record<string, string>)["Content-Type"]).toBe("audio/mp4");

    expect(result.requestId).toBe("req-xyz-456");
    expect(result.transcript).toBe("Hello, I have knee pain.");
    expect(result.languageCode).toBe("en-IN");
    expect(result.languageProbability).toBe(0.98);
    expect(result.segments).toEqual([
      {
        startTimeSeconds: 0.01,
        endTimeSeconds: 0.5,
        text: "Hello,",
        speakerId: "0",
      },
      {
        startTimeSeconds: 0.8,
        endTimeSeconds: 2.2,
        text: "I have knee pain.",
        speakerId: "1",
      },
    ]);
  });

  it("accepts both chunk-based and word-keyed timestamp payloads from the docs", async () => {
    let statusCalls = 0;
    fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? "GET";

      if (url === "https://api.sarvam.ai/speech-to-text/job/v1" && method === "POST") {
        return new Response(
          JSON.stringify({
            job_id: "job-words-123",
            job_state: "Accepted",
            storage_container_type: "Azure",
            job_parameters: {},
          }),
          { status: 202 },
        );
      }

      if (url === "https://api.sarvam.ai/speech-to-text/job/v1/upload-files" && method === "POST") {
        return new Response(
          JSON.stringify({
            job_id: "job-words-123",
            job_state: "Accepted",
            storage_container_type: "Azure",
            upload_urls: {
              "audio.m4a": {
                file_url: "https://upload.example/audio.m4a",
              },
            },
          }),
          { status: 200 },
        );
      }

      if (url === "https://upload.example/audio.m4a" && method === "PUT") {
        return new Response(null, { status: 201 });
      }

      if (url === "https://api.sarvam.ai/speech-to-text/job/v1/job-words-123/start" && method === "POST") {
        return new Response(
          JSON.stringify({
            job_id: "job-words-123",
            job_state: "Pending",
            storage_container_type: "Azure",
          }),
          { status: 200 },
        );
      }

      if (url === "https://api.sarvam.ai/speech-to-text/job/v1/job-words-123/status" && method === "GET") {
        statusCalls += 1;
        const payload = statusCalls === 1
          ? {
              job_id: "job-words-123",
              job_state: "Running",
              storage_container_type: "Azure",
            }
          : {
              job_id: "job-words-123",
              job_state: "Completed",
              storage_container_type: "Azure",
              job_details: [
                {
                  state: "Success",
                  inputs: [{ file_name: "audio.m4a", file_id: "input-0" }],
                  outputs: [{ file_name: "0.json", file_id: "output-0" }],
                },
              ],
            };
        return new Response(
          JSON.stringify(payload),
          { status: 200 },
        );
      }

      if (url === "https://api.sarvam.ai/speech-to-text/job/v1/download-files" && method === "POST") {
        return new Response(
          JSON.stringify({
            job_id: "job-words-123",
            job_state: "Completed",
            storage_container_type: "Azure",
            download_urls: {
              "0.json": {
                file_url: "https://download.example/0.json",
              },
            },
          }),
          { status: 200 },
        );
      }

      if (url === "https://download.example/0.json" && method === "GET") {
        return new Response(
          JSON.stringify({
            request_id: "req-words-789",
            transcript: "Patient reports shoulder pain.",
            language_code: "en-IN",
            language_probability: 0.94,
            timestamps: {
              words: ["Patient reports", "shoulder pain."],
              start_time_seconds: [0.0, 1.2],
              end_time_seconds: [1.0, 2.6],
            },
          }),
          { status: 200 },
        );
      }

      return new Response(
        JSON.stringify({
          error: {
            code: "not_found_error",
            message: `Unexpected ${method} ${url}`,
          },
        }),
        { status: 404 },
      );
    });
    vi.stubGlobal("fetch", fetchSpy);

    const transcribePromise = sttProvider.transcribe(Buffer.from("mock-audio"), {
      enableDiarization: true,
      numSpeakers: 2,
    });

    await vi.advanceTimersByTimeAsync(5000);
    await vi.runAllTimersAsync();

    const result = await transcribePromise;
    expect(result.segments).toEqual([
      {
        startTimeSeconds: 0,
        endTimeSeconds: 1,
        text: "Patient reports",
      },
      {
        startTimeSeconds: 1.2,
        endTimeSeconds: 2.6,
        text: "shoulder pain.",
      },
    ]);
  });

  it("fails batch jobs that complete with failed files instead of downloading phantom outputs", async () => {
    const providerText = "Patient Karan Rao has a lumbar disc injury; token=provider-secret-456";
    const exceptionText = "Patient Karan Rao exception; api_key=provider-secret-789";
    fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? "GET";

      if (url === "https://api.sarvam.ai/speech-to-text/job/v1" && method === "POST") {
        return new Response(JSON.stringify({ job_id: "job-failed-123" }), { status: 202 });
      }

      if (url === "https://api.sarvam.ai/speech-to-text/job/v1/upload-files" && method === "POST") {
        return new Response(
          JSON.stringify({
            upload_urls: {
              "audio.m4a": {
                file_url: "https://upload.example/audio.m4a",
              },
            },
          }),
          { status: 200 },
        );
      }

      if (url === "https://upload.example/audio.m4a" && method === "PUT") {
        return new Response(null, { status: 201 });
      }

      if (url === "https://api.sarvam.ai/speech-to-text/job/v1/job-failed-123/start" && method === "POST") {
        return new Response(JSON.stringify({ job_id: "job-failed-123", job_state: "Pending" }), { status: 200 });
      }

      if (url === "https://api.sarvam.ai/speech-to-text/job/v1/job-failed-123/status" && method === "GET") {
        return new Response(
          JSON.stringify({
            job_id: "job-failed-123",
            job_state: "Completed",
            request_id: "req-failed-123",
            successful_files_count: 0,
            failed_files_count: 1,
            error_message: providerText,
            job_details: [
              {
                state: "API Error",
                inputs: [{ file_name: "audio.m4a", file_id: "input-0" }],
                outputs: [],
                error_message: providerText,
                exception_name: exceptionText,
              },
            ],
          }),
          { status: 200 },
        );
      }

      return new Response(
        JSON.stringify({
          error: {
            code: "not_found_error",
            message: `Unexpected ${method} ${url}`,
          },
        }),
        { status: 404 },
      );
    });
    vi.stubGlobal("fetch", fetchSpy);

    const transcribePromise = sttProvider.transcribe(Buffer.from("mock-audio"), {
      enableDiarization: true,
    });
    const rejectionExpectation = expect(transcribePromise).rejects.toMatchObject({
      name: "SarvamSttError",
      code: "job_failed",
      requestId: "req-failed-123",
      isRetryable: false,
      message: "Sarvam STT job failed",
    });

    await vi.advanceTimersByTimeAsync(5000);
    await vi.runAllTimersAsync();

    await rejectionExpectation;
    expect(fetchSpy.mock.calls.some(([url]) => String(url).includes("/download-files"))).toBe(false);
  });

  it("uses safe HTTP failure codes without exposing nested Sarvam error text", async () => {
    const providerText = "job_parameters contains Patient Anika Singh clinical details";
    fetchSpy = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          error: {
            code: "invalid_request_error",
            message: providerText,
            request_id: "req-create-123",
          },
        }),
        { status: 400 },
      ),
    );
    vi.stubGlobal("fetch", fetchSpy);

    await expect(
      sttProvider.transcribe(Buffer.from("mock-audio"), { enableDiarization: true }),
    ).rejects.toMatchObject({
      name: "SarvamSttError",
      code: "http_400",
      requestId: "req-create-123",
      isRetryable: false,
      message: "Sarvam STT job creation failed (400)",
    });
  });
});

describe("providerErrors", () => {
  it("ProviderError exposes retryable and providerRequestId", () => {
    const error = new ProviderError(
      "Rate limit exceeded",
      "rate_limited",
      "req-abc-123",
      true,
    );

    expect(error.isRetryable).toBe(true);
    expect(error.requestId).toBe("req-abc-123");
    expect(error.code).toBe("rate_limited");
    expect(error.name).toBe("ProviderError");

    // Error message for logging includes detail
    expect(error.message).toContain("Rate limit exceeded");
  });

  it("non-retryable errors expose false for retryable", () => {
    const error = new ProviderError(
      "Invalid API key",
      "invalid_api_key",
      null,
      false,
    );

    expect(error.isRetryable).toBe(false);
    expect(error.requestId).toBeNull();
  });

  it("route-safe message does not expose raw provider payloads", () => {
    // Provider error message is the developer-friendly message, not raw JSON
    const error = new ProviderError(
      "Sarvam API returned 500",
      "internal_error",
      "req-safe-789",
      true,
    );

    // The message is human-readable, not raw JSON blob
    expect(error.message).not.toContain("{");
    expect(error.message).not.toContain("<html");
    expect(error.message).toContain("Sarvam");

    // requestId is safe to expose
    expect(error.requestId).toBe("req-safe-789");
  });
});

describe("dropEmptyLabelledLines", () => {
  it("drops labelled lines whose value is only an absence", () => {
    const text = [
      "Working diagnosis: lateral elbow tendinopathy.",
      "Differentials:",
      "- Radial tunnel syndrome: tender over the supinator.",
      "Contributing factors: none mentioned.",
      "- Sleep: not reported",
    ].join("\n");
    expect(dropEmptyLabelledLines(text)).toBe(
      "Working diagnosis: lateral elbow tendinopathy.\nDifferentials:\n- Radial tunnel syndrome: tender over the supinator.",
    );
  });

  it("keeps lines with real content and empty headings", () => {
    const text = "Differentials:\n- Contributing factors: desk work, poor sleep";
    expect(dropEmptyLabelledLines(text)).toBe(text);
  });
});

describe("withoutUnrecordedFindings", () => {
  const message =
    "You have a strain in your lower back. Today we checked your back and found stiffness. Do pelvic tilts, 10 reps twice a day. We will see you in 1 week.";

  it("drops sentences reporting an examination when the Objective is empty", () => {
    expect(withoutUnrecordedFindings(message, "")).toBe(
      "You have a strain in your lower back. Do pelvic tilts, 10 reps twice a day. We will see you in 1 week.",
    );
  });

  it("keeps them when the clinician recorded results", () => {
    expect(withoutUnrecordedFindings(message, "- Lumbar flexion: fingertips to knee")).toBe(message);
  });
});

describe("withUrgentScreenOnly", () => {
  const objective = "Neurological screen\n- Hoffmann's sign R/L: ___ / ___\nOutcome measure\n- NDI score: ___";

  it("drops the outcome measure when Plan item 1 is an urgent referral", () => {
    const plan = "1. Urgent referral today to a spine surgeon.\n2. Education: no neck exercises yet.";
    expect(withUrgentScreenOnly(objective, plan)).toBe(
      "Neurological screen\n- Hoffmann's sign R/L: ___ / ___",
    );
  });

  it("drops joint range and the referred-pain screen, but keeps nerve tests", () => {
    const plan = "1. Urgent referral today to the emergency department.";
    const withRange =
      "Range of motion\n- Lumbar flexion (deg): ___\n- Straight leg raise (deg) R/L: ___ / ___\nReferred-pain screen\n- Hip range of motion: ___\nNeurological screen\n- Saddle sensation: ___";
    expect(withUrgentScreenOnly(withRange, plan)).toBe(
      "Range of motion\n- Straight leg raise (deg) R/L: ___ / ___\nNeurological screen\n- Saddle sensation: ___",
    );
  });

  it("drops tests that provoke symptoms by loading the spine, but keeps a dictated one", () => {
    const plan = "1. Urgent referral today to a spine surgeon.";
    const provoking =
      "Special tests\n- Spurling's test: ___\n- Slump test: ___\n- Neck distraction test: negative\nNeurological screen\n- Hoffmann's sign R/L: ___ / ___";
    expect(withUrgentScreenOnly(provoking, plan)).toBe(
      "Special tests\n- Neck distraction test: negative\nNeurological screen\n- Hoffmann's sign R/L: ___ / ___",
    );
  });

  it("keeps it in a routine note", () => {
    const plan = "1. Education: expected course.\n2. Refer to GP if no better in 6 weeks.";
    expect(withUrgentScreenOnly(objective, plan)).toBe(objective);
  });
});

describe("withoutEarlyPostOpSpecialTests", () => {
  const objective =
    "Range of motion\n- Passive flexion (deg): ___\nSpecial tests\n- Empty can test: ___\n- Drop arm test: ___\nNeurological screen\n- Cervical spine screen: ___";

  it("drops special tests within 12 weeks of surgery", () => {
    const transcript = "56 year old, four weeks after arthroscopic right rotator cuff repair. Still in a sling.";
    expect(withoutEarlyPostOpSpecialTests(objective, transcript)).toBe(
      "Range of motion\n- Passive flexion (deg): ___\nNeurological screen\n- Cervical spine screen: ___",
    );
  });

  it("keeps a special test result that was dictated", () => {
    const withResult = objective.replace("- Drop arm test: ___", "- Drop arm test: negative");
    expect(withoutEarlyPostOpSpecialTests(withResult, "Four weeks after rotator cuff repair.")).toBe(
      "Range of motion\n- Passive flexion (deg): ___\nSpecial tests\n- Drop arm test: negative\nNeurological screen\n- Cervical spine screen: ___",
    );
  });

  it("keeps them after 12 weeks, or when the surgery was long ago", () => {
    expect(withoutEarlyPostOpSpecialTests(objective, "Four months after rotator cuff repair.")).toBe(objective);
    expect(withoutEarlyPostOpSpecialTests(objective, "Shoulder pain for two weeks. Knee replacement in 2019.")).toBe(
      objective,
    );
  });

  it("reads days, weeks and months, before or after the operation name", () => {
    expect(withinTwelveWeeksOfSurgery("ten days after right ACL reconstruction")).toBe(true);
    expect(withinTwelveWeeksOfSurgery("total knee replacement 3 weeks ago")).toBe(true);
    expect(withinTwelveWeeksOfSurgery("two months after the operation")).toBe(true);
    expect(withinTwelveWeeksOfSurgery("12 weeks after ACL reconstruction")).toBe(false);
    expect(withinTwelveWeeksOfSurgery("Knee pain for three weeks.")).toBe(false);
  });
});

describe("withUrgentReferralFirst", () => {
  it("moves an urgent referral to item 1 and renumbers", () => {
    const plan =
      "1. Education: explain the suspicion of DVT.\n2. Urgent referral today to the emergency department for duplex ultrasound.\n3. Review after medical clearance.";
    expect(withUrgentReferralFirst(plan)).toBe(
      "1. Urgent referral today to the emergency department for duplex ultrasound.\n2. Education: explain the suspicion of DVT.\n3. Review after medical clearance.",
    );
  });

  it("leaves a routine plan with a conditional referral alone", () => {
    const plan = "1. Education: expected course.\n2. Exercise: walking daily.\n3. Review in 1 week; refer urgently if leg weakness develops.";
    expect(withUrgentReferralFirst(plan)).toBe(plan);
  });
});

describe("withoutUndictatedResults", () => {
  it("blanks a result the clinician never dictated", () => {
    const objective = "Special tests\n- Lachman test: no\n- McMurray test: negative\nPalpation\n- Medial joint line tenderness: tender";
    expect(withoutUndictatedResults(objective, "Knee pain after a twist. McMurray negative.")).toBe(
      "Special tests\n- Lachman test: ___\n- McMurray test: negative\nPalpation\n- Medial joint line tenderness: ___",
    );
  });

  it("keeps dictated results however they were worded", () => {
    const objective = "- Knee flexion (deg): 0-110\n- Quadriceps strength (0-5): 4/5\n- Resisted external rotation (0-5): 4/5, painful\n- Surgical wound: staples removed";
    const dictation = "Flexion 0 to 110 degrees, quads 4 out of 5, resisted external rotation 4 out of 5 and painful. Staples removed.";
    expect(withoutUndictatedResults(objective, dictation)).toBe(objective);
  });

  it("leaves hints beside a blank alone", () => {
    const objective = "- Kujala (AKPS): ___ / 100\n- Saddle sensation: ___ (present/absent)\n- Weight loss: ___ kg";
    expect(withoutUndictatedResults(objective, "Back pain.")).toBe(objective);
  });
});

describe("withSidesLabelled", () => {
  it("labels a pair of blanks R/L, and gives a one-result item one blank", () => {
    expect(withSidesLabelled("- Knee flexion (deg): ___ / ___\n- Gait: ___ / ___\n- Lumbar spine flexion: ___ / ___")).toBe(
      "- Knee flexion (deg) R/L: ___ / ___\n- Gait: ___\n- Lumbar spine flexion: ___",
    );
  });

  it("turns an unlabelled run of three blanks into an R/L pair", () => {
    expect(withSidesLabelled("- Hip abduction strength (0-5): ___ / ___ / ___\n- Lumbar extension (deg): ___ / ___ / ___")).toBe(
      "- Hip abduction strength (0-5) R/L: ___ / ___\n- Lumbar extension (deg): ___",
    );
  });

  it("leaves items that already say what the blanks are", () => {
    const objective = "- Hip internal rotation (deg) R/L: ___ / ___\n- Cervical flexion/extension (deg): ___ / ___";
    expect(withSidesLabelled(objective)).toBe(objective);
  });
});

describe("withReferredScreenSeparate", () => {
  it("moves joint range out of the neurological screen", () => {
    const objective =
      "Neurological screen\n- Slump test: ___\n- Hip internal rotation (deg) R/L: ___ / ___\nOutcome measure\n- KOOS: ___";
    expect(withReferredScreenSeparate(objective)).toBe(
      "Neurological screen\n- Slump test: ___\nReferred-pain screen\n- Hip internal rotation (deg) R/L: ___ / ___\nOutcome measure\n- KOOS: ___",
    );
  });

  it("adds to an existing referred-pain screen and drops an emptied heading", () => {
    const objective =
      "Neurological screen\n- Cervical spine range of motion: ___\nReferred-pain screen\n- Thoracic spine: ___\nFunction\n- Grip: ___";
    expect(withReferredScreenSeparate(objective)).toBe(
      "Referred-pain screen\n- Thoracic spine: ___\n- Cervical spine range of motion: ___\nFunction\n- Grip: ___",
    );
  });
});

describe("repair of the patient summary", () => {
  const reply = (message: string) =>
    new Response(
      JSON.stringify({
        id: "chatcmpl-1",
        choices: [{ index: 0, message: { role: "assistant", content: JSON.stringify({ message, safetyNote: null, followUp: null }) } }],
      }),
      { status: 200 },
    );
  const soap = { subjective: "Knee pain.", objective: "", assessment: "Knee pain.", plan: "1. Isometric quadriceps sets, twice a day." };

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("asks once for plain words when a clinical word survives", async () => {
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(reply("Do isometric holds twice a day."))
      .mockResolvedValueOnce(reply("Push against the wall without moving, twice a day."));
    vi.stubGlobal("fetch", fetchSpy);

    const draft = await createSarvamPatientSummaryProvider(MOCK_API_KEY).generatePatientSummary({ validatedSoap: soap });

    expect(draft.message).toBe("Push against the wall without moving, twice a day.");
    const body = JSON.parse((fetchSpy.mock.calls[1] as [string, RequestInit])[1].body as string);
    expect(body.messages.at(-1).content).toContain("would not understand: isometric");
  });

  it("asks for the exercises when the message leaves them out, and keeps a repair only if it is better", async () => {
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(reply("You have knee pain."))
      .mockResolvedValueOnce(reply("You have knee pain. Tighten your thigh muscle, 10 times, twice a day."));
    vi.stubGlobal("fetch", fetchSpy);
    const draft = await createSarvamPatientSummaryProvider(MOCK_API_KEY).generatePatientSummary({ validatedSoap: soap });
    expect(draft.message).toContain("10 times, twice a day");
    const body = JSON.parse((fetchSpy.mock.calls[1] as [string, RequestInit])[1].body as string);
    expect(body.messages.at(-1).content).toContain("leaves out the home exercises");

    const worse = vi.fn().mockResolvedValueOnce(reply("You have knee pain.")).mockResolvedValueOnce(reply("Knee."));
    vi.stubGlobal("fetch", worse);
    const kept = await createSarvamPatientSummaryProvider(MOCK_API_KEY).generatePatientSummary({ validatedSoap: soap });
    expect(kept.message).toBe("You have knee pain.");
  });

  it("makes one call when the message is already plain, and keeps the first draft if the rewrite fails", async () => {
    const plain = vi.fn().mockResolvedValueOnce(reply("Tighten your thigh muscle twice a day."));
    vi.stubGlobal("fetch", plain);
    await createSarvamPatientSummaryProvider(MOCK_API_KEY).generatePatientSummary({ validatedSoap: soap });
    expect(plain).toHaveBeenCalledTimes(1);

    const failing = vi
      .fn()
      .mockResolvedValueOnce(reply("Do isometric holds twice a day."))
      .mockResolvedValueOnce(new Response("busy", { status: 503 }));
    vi.stubGlobal("fetch", failing);
    const draft = await createSarvamPatientSummaryProvider(MOCK_API_KEY).generatePatientSummary({ validatedSoap: soap });
    expect(draft.message).toBe("Do isometric holds twice a day.");
  });
});

describe("withoutDiscouragedTests", () => {
  it("drops Homans' test however it is spelt", () => {
    expect(withoutDiscouragedTests("Special tests\n- Homan's test: ___\n- Homans sign: ___\n- Wells score: ___")).toBe(
      "Special tests\n- Wells score: ___",
    );
  });
});

describe("a too-short Objective", () => {
  const reply = (objective: string) =>
    new Response(
      JSON.stringify({
        id: "chatcmpl-1",
        choices: [
          {
            index: 0,
            message: {
              role: "assistant",
              content: JSON.stringify({ subjective: "Knee pain.", objective, assessment: "Working diagnosis: knee pain.", plan: "1. Review in 1 week." }),
            },
          },
        ],
      }),
      { status: 200 },
    );

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("is asked for once more, and the fuller checklist is kept", async () => {
    const full = "Observation\n- Effusion: ___\n- Gait: ___\nPalpation\n- Joint line: ___\nSpecial tests\n- McMurray test: ___\n- Lachman test: ___";
    const fetchSpy = vi.fn().mockResolvedValueOnce(reply("Observation\n- Effusion: ___")).mockResolvedValueOnce(reply(full));
    vi.stubGlobal("fetch", fetchSpy);

    const draft = await createSarvamClinicalNoteProvider(MOCK_API_KEY).generateSoapDraft({ transcript: "Knee pain." });

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(draft.objective).toContain("- Lachman test: ___");
  });
  it("asks once more when a redraft with an instruction comes back unchanged", async () => {
    const current = { subjective: "Knee pain.", objective: "", assessment: "Working diagnosis: knee pain.", plan: "1. Review in 1 week." };
    const answer = (plan: string) =>
      new Response(
        JSON.stringify({ id: "c", choices: [{ index: 0, message: { role: "assistant", content: JSON.stringify({ ...current, plan }) } }] }),
        { status: 200 },
      );
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(answer("1. Review in 1 week."))
      .mockResolvedValueOnce(answer("1. Knee brace for walking.\n2. Review in 1 week."));
    vi.stubGlobal("fetch", fetchSpy);

    const draft = await createSarvamClinicalNoteProvider(MOCK_API_KEY).generateSoapDraft({
      transcript: "Knee pain.",
      regenerate: { section: "plan", currentSections: current, hint: "Add a knee brace." },
    });

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(draft.plan).toContain("Knee brace");
  });
});

describe("withDictatedFindings", () => {
  it("puts back a dropped finding under its heading, in place of a blank that asks for it", () => {
    const objective =
      "Palpation\n- Joint line tenderness: ___\n- Patellar tendon tenderness: ___\nRange of motion\n- Hip flexion (deg) R/L: ___ / ___";
    const findings = [
      { heading: "Palpation" as const, item: "Medial joint line tenderness", result: "tender" },
      { heading: "Range of motion" as const, item: "Knee flexion (deg)", result: "0-110" },
    ];
    expect(withDictatedFindings(objective, findings)).toBe(
      "Palpation\n- Patellar tendon tenderness: ___\n- Medial joint line tenderness: tender\nRange of motion\n- Hip flexion (deg) R/L: ___ / ___\n- Knee flexion (deg): 0-110",
    );
  });

  it("leaves a finding the Objective already has, and replaces a mangled one", () => {
    const objective =
      "Strength\n- Resisted external rotation (0-5) R/L: 4/5, painful: ___ / ___\nSpecial tests\n- Hawkins-Kennedy test: positive";
    const findings = [
      { heading: "Strength" as const, item: "Resisted external rotation", result: "4/5, painful" },
      { heading: "Special tests" as const, item: "Hawkins-Kennedy test", result: "positive" },
    ];
    expect(withDictatedFindings(objective, findings)).toBe(
      "Strength\n- Resisted external rotation: 4/5, painful\nSpecial tests\n- Hawkins-Kennedy test: positive",
    );
  });

  it("fills a blank that names the same test more fully, and reads an item written into the result", () => {
    const objective = "Range of motion\n- Painful arc: ___ to ___ deg\nSpecial tests\n- Hawkins-Kennedy test: ___\n- Neer impingement test: ___";
    const findings = [
      { heading: "Range of motion" as const, item: "Shoulder abduction", result: "Painful arc: 70-120 deg" },
      { heading: "Special tests" as const, item: "Hawkins test", result: "positive" },
      { heading: "Special tests" as const, item: "Neer test", result: "positive" },
    ];
    expect(withDictatedFindings(objective, findings)).toBe(
      "Range of motion\n- Painful arc: 70-120 deg\nSpecial tests\n- Hawkins test: positive\n- Neer test: positive",
    );
  });

  it("adds a missing heading in its usual place", () => {
    const objective = "Observation\n- Posture: ___\nSpecial tests\n- Neer test: ___";
    const findings = [{ heading: "Range of motion" as const, item: "Painful arc", result: "70-120 deg" }];
    expect(withDictatedFindings(objective, findings)).toBe(
      "Observation\n- Posture: ___\nRange of motion\n- Painful arc: 70-120 deg\nSpecial tests\n- Neer test: ___",
    );
  });

  it("is applied to a first draft, and a finding not in the dictation stays blank", async () => {
    const content = JSON.stringify({
      examFindings: [
        { heading: "Range of motion", item: "Painful arc", result: "70-120 deg" },
        { heading: "Special tests", item: "Lachman test", result: "negative" },
      ],
      subjective: "Shoulder pain.",
      objective: "Observation\n- Posture: ___\n- Swelling: ___\nSpecial tests\n- Neer test: ___\n- Hawkins test: ___\n- Empty can test: ___",
      assessment: "Working diagnosis: shoulder pain.",
      plan: "1. Review in 1 week.",
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce(
        new Response(JSON.stringify({ id: "c1", choices: [{ index: 0, message: { role: "assistant", content } }] }), { status: 200 }),
      ),
    );
    const draft = await createSarvamClinicalNoteProvider(MOCK_API_KEY).generateSoapDraft({
      transcript: "Shoulder pain. Painful arc between 70 and 120 degrees.",
    });
    vi.unstubAllGlobals();
    expect(draft.objective).toContain("Range of motion\n- Painful arc: 70-120 deg");
    expect(draft.objective).toContain("- Lachman test: ___");
    expect(draft).not.toHaveProperty("examFindings");
  });
});

describe("withoutRepeatedFindings", () => {
  const findings = [
    { heading: "Observation" as const, item: "Effusion", result: "mild" },
    { heading: "Range of motion" as const, item: "Knee flexion (deg)", result: "0-110" },
    { heading: "Strength" as const, item: "Quadriceps strength (0-5)", result: "4/5" },
    { heading: "Special tests" as const, item: "McMurray test", result: "negative" },
    { heading: "Range of motion" as const, item: "Shoulder abduction", result: "Painful arc: 70-120 deg" },
  ];

  it("drops Subjective lines that report the examination, and keeps the history", () => {
    const subjective = [
      "55-year-old male.",
      "- Right medial knee pain for 2 months, worse on stairs.",
      "- Swelling appeared the next day.",
      "- Knee flexion 0 to 110 degrees.",
      "- Quadriceps 4 out of 5.",
      "- McMurray test negative.",
      "- Mild effusion noted on examination.",
      "- Painful arc between 70 and 120 degrees.",
    ].join("\n");
    expect(withoutRepeatedFindings(subjective, findings)).toBe(
      "55-year-old male.\n- Right medial knee pain for 2 months, worse on stairs.\n- Swelling appeared the next day.",
    );
  });

  it("drops an 'On examination' summary line, and changes nothing when nothing was examined", () => {
    const subjective = "55-year-old male.\n- Knee pain.\n- On examination: mild effusion, McMurray negative.";
    expect(withoutRepeatedFindings(subjective, findings)).toBe("55-year-old male.\n- Knee pain.");
    expect(withoutRepeatedFindings(subjective, [])).toBe(subjective);
  });
});

describe("withoutUntranslatedHindi", () => {
  const transcript = "38 saal ka male hai, right knee twist ho gaya. Thumb mein dard. Paalthi maar ke nahi baith paata.";

  it("drops Hindi kept in brackets, and keeps English glosses", () => {
    const subjective = "38-year-old male.\n- Pain at the base of the thumb (thumb).\n- Unable to sit cross-legged (paalthi maar ke baithna).\n- Knee gives way (on the floor).";
    const note = `${subjective}\nPalpation\n- Thumb base tenderness: ___`;
    expect(withoutUntranslatedHindi(subjective, note, transcript)).toBe(
      "38-year-old male.\n- Pain at the base of the thumb (thumb).\n- Unable to sit cross-legged.\n- Knee gives way (on the floor).",
    );
  });

  it("changes nothing in an English dictation", () => {
    const subjective = "- Knee pain (paalthi).";
    expect(withoutUntranslatedHindi(subjective, subjective, "Knee pain, paalthi.")).toBe(subjective);
  });
});
