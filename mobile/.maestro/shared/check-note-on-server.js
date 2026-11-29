// Checks, through the API, whether any note of PATIENT_ID contains TEXT.
// EXPECT=present waits up to TIMEOUT_MS for it to arrive (the app syncs in
// the background); EXPECT=absent checks it has not reached the server yet.
function sleep(ms) {
  try {
    Java.type("java.lang.Thread").sleep(ms);
  } catch {
    const start = Date.now();
    while (Date.now() - start < ms) {
      // Busy wait fallback.
    }
  }
}

function signIn() {
  const response = http.post(`${API_URL}/api/v1/auth/login`, {
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: LOGIN_EMAIL, password: LOGIN_PASSWORD }),
  });
  if (response.status !== 200) {
    throw new Error(`API sign-in failed with HTTP ${response.status}`);
  }
  return json(response.body).accessToken;
}

function serverHasText(accessToken) {
  const headers = { Authorization: `Bearer ${accessToken}` };
  const timeline = http.get(`${API_URL}/api/v1/patients/${PATIENT_ID}/timeline`, { headers });
  if (timeline.status !== 200) {
    throw new Error(`Timeline request failed with HTTP ${timeline.status}`);
  }
  for (const item of json(timeline.body).data.items) {
    const note = http.get(
      `${API_URL}/api/v1/patients/${PATIENT_ID}/sessions/${item.id}/note`,
      { headers },
    );
    if (note.status !== 200) continue;
    const sections = json(note.body).data.sections || {};
    for (const key of Object.keys(sections)) {
      if (String(sections[key] || "").indexOf(TEXT) !== -1) return true;
    }
  }
  return false;
}

const accessToken = signIn();
if (EXPECT === "absent") {
  if (serverHasText(accessToken)) {
    throw new Error(`"${TEXT}" reached the server while the device was offline`);
  }
  console.log(`Not on the server yet, as expected: "${TEXT}"`);
} else {
  const timeoutMs = Number(typeof TIMEOUT_MS === "undefined" ? 60000 : TIMEOUT_MS);
  const deadline = Date.now() + timeoutMs;
  let found = serverHasText(accessToken);
  while (!found && Date.now() < deadline) {
    sleep(2000);
    found = serverHasText(accessToken);
  }
  if (!found) {
    throw new Error(`"${TEXT}" did not reach the server within ${timeoutMs}ms`);
  }
  console.log(`Synced to the server: "${TEXT}"`);
}
