// The silent-refresh flow waits past the access-token lifetime, so the
// backend must issue short-lived tokens (15 minutes in production).
const response = http.post(`${API_URL}/api/v1/auth/login`, {
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ email: LOGIN_EMAIL, password: LOGIN_PASSWORD }),
});
if (response.status !== 200) {
  throw new Error(`API sign-in failed with HTTP ${response.status}`);
}
const lifetime = json(response.body).expiresInSeconds;
if (lifetime > 20) {
  throw new Error(
    `Access tokens last ${lifetime}s. Start the backend with ACCESS_TOKEN_TTL_SECONDS=20 for this flow.`,
  );
}
console.log(`Access tokens last ${lifetime}s.`);
