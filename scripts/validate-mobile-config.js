const apiBaseUrl = process.env.VITE_API_BASE_URL?.trim();

if (!apiBaseUrl) {
  throw new Error("VITE_API_BASE_URL must point to the deployed HTTPS API before building the native app.");
}

let parsedApiUrl;
try {
  parsedApiUrl = new URL(apiBaseUrl);
} catch {
  throw new Error("VITE_API_BASE_URL must be an absolute HTTPS URL.");
}

if (parsedApiUrl.protocol !== "https:") {
  throw new Error("VITE_API_BASE_URL must use HTTPS.");
}

if (parsedApiUrl.username || parsedApiUrl.password || parsedApiUrl.search || parsedApiUrl.hash) {
  throw new Error("VITE_API_BASE_URL must not contain credentials, a query, or a fragment.");
}

const oneSignalAppId = process.env.VITE_ONESIGNAL_APP_ID?.trim();
if (oneSignalAppId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(oneSignalAppId)) {
  throw new Error("VITE_ONESIGNAL_APP_ID must be a valid OneSignal app ID.");
}
if (!oneSignalAppId) {
  console.warn("VITE_ONESIGNAL_APP_ID is not set; OneSignal push will not initialize in the native app.");
}
