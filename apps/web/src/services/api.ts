const configuredApiBaseUrl = import.meta.env?.VITE_API_BASE_URL?.trim().replace(/\/+$/, "");

export function getApiRequestUrl(input: string | URL | Request, pageUrl: string, apiBaseUrl?: string): string | null {
  const inputUrl = input instanceof Request ? input.url : input.toString();
  const resolvedUrl = new URL(inputUrl, pageUrl);
  const pageOrigin = new URL(pageUrl).origin;

  if (
    resolvedUrl.origin !== pageOrigin ||
    !/^\/api(?:\/|$)/.test(resolvedUrl.pathname) ||
    !apiBaseUrl
  ) {
    return null;
  }

  const apiOrigin = new URL(apiBaseUrl);
  return new URL(`${resolvedUrl.pathname}${resolvedUrl.search}${resolvedUrl.hash}`, apiOrigin).toString();
}

export function apiFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const pageUrl = window.location.href;
  const requestUrl = getApiRequestUrl(input, pageUrl, configuredApiBaseUrl);
  if (!requestUrl) return window.fetch(input, init);

  const request = input instanceof Request ? new Request(requestUrl, input) : requestUrl;
  return window.fetch(request, {
    ...init,
    credentials: "include",
  });
}

export function getRealtimeUrl(pageUrl: string, apiBaseUrl?: string): string {
  const apiOrigin = apiBaseUrl?.trim()
    ? new URL(apiBaseUrl)
    : new URL(pageUrl);
  apiOrigin.protocol = apiOrigin.protocol === "https:" ? "wss:" : "ws:";
  apiOrigin.pathname = "/ws";
  apiOrigin.search = "";
  apiOrigin.hash = "";
  return apiOrigin.toString();
}
