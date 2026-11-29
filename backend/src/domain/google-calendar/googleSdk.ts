import { OAuth2Client } from "google-auth-library";
import { calendar } from "googleapis/build/src/apis/calendar/index.js";

/**
 * The two pieces of the Google SDK this app uses: the OAuth client and the
 * Calendar v3 API. Importing them directly, not through `googleapis`' index,
 * keeps every other Google API (about 12 MB) out of the Lambda bundles.
 * Same shape as `import { google } from "googleapis"`.
 */
export const google = {
  auth: { OAuth2: OAuth2Client },
  calendar,
};
