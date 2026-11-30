// Waits WAIT_MS milliseconds (for example, past the access-token lifetime).
const waitMs = Number(WAIT_MS);
console.log(`Waiting ${waitMs}ms.`);

try {
  Java.type("java.lang.Thread").sleep(waitMs);
} catch {
  const start = Date.now();
  while (Date.now() - start < waitMs) {
    // Busy wait fallback for JS runtimes without Java interop.
  }
}
