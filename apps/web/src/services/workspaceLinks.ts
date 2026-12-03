export function isWorkspaceDeepLink(search: string, hash: string): boolean {
  const params = new URLSearchParams(search);
  return params.has("workspaceId") || params.has("workspace") || hash === "#workspace";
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
