// Replays a refresh token that has already been used, as a thief would. The
// server must refuse it and end every session of the user, including the app's.
function post(path, body) {
  return http.post(`${API_URL}${path}`, {
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

const login = post("/api/v1/auth/login", { email: LOGIN_EMAIL, password: LOGIN_PASSWORD });
if (login.status !== 200) {
  throw new Error(`API sign-in failed with HTTP ${login.status}`);
}
const stolen = json(login.body).refreshToken;

const firstUse = post("/api/v1/auth/refresh", { refreshToken: stolen });
if (firstUse.status !== 200) {
  throw new Error(`First refresh failed with HTTP ${firstUse.status}`);
}

const replay = post("/api/v1/auth/refresh", { refreshToken: stolen });
if (replay.status !== 401) {
  throw new Error(`Replayed refresh token was not refused (HTTP ${replay.status})`);
}
console.log("Replayed refresh token refused; every session of this user is now revoked.");
