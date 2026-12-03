export function isWorkspaceDeepLink(search: string, hash: string): boolean {
  const params = new URLSearchParams(search);
  return params.has("workspaceId") ||
    params.has("workspace") ||
    params.get("tab") === "workspace" ||
    hash === "#workspace";
}

export function isWorkspaceInviteUrl(url: string, currentOrigin: string): boolean {
  try {
    const appOrigin = new URL(currentOrigin).origin;
    const inviteUrl = new URL(url, appOrigin);
    return inviteUrl.origin === appOrigin && isWorkspaceDeepLink(inviteUrl.search, inviteUrl.hash);
  } catch {
    return false;
  }
}

export function clearWorkspaceDeepLink(url: URL): boolean {
  if (!isWorkspaceDeepLink(url.search, url.hash)) return false;
  url.searchParams.delete("workspaceId");
  url.searchParams.delete("workspace");
  if (url.searchParams.get("tab") === "workspace") {
    url.searchParams.delete("tab");
  }
  if (url.hash === "#workspace") url.hash = "";
  return true;
}
