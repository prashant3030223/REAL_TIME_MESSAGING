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
