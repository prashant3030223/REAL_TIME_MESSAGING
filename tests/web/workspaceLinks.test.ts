import test from "node:test";
import assert from "node:assert/strict";
import { isWorkspaceDeepLink, isWorkspaceInviteUrl } from "../../apps/web/src/services/workspaceLinks.js";

test("recognizes workspace links from query parameters and the workspace hash", () => {
  assert.equal(isWorkspaceDeepLink("?workspaceId=workspace-1", ""), true);
  assert.equal(isWorkspaceDeepLink("?workspace", ""), true);
  assert.equal(isWorkspaceDeepLink("", "#workspace"), true);
  assert.equal(isWorkspaceDeepLink("?tab=chats", ""), false);
});

test("keeps same-origin workspace invites in the current app tab", () => {
  const appOrigin = "https://connect-sphere.example";

  assert.equal(
    isWorkspaceInviteUrl(`${appOrigin}/?workspaceId=workspace-1#workspace`, appOrigin),
    true,
  );
  assert.equal(
    isWorkspaceInviteUrl("https://external.example/?workspaceId=workspace-1", appOrigin),
    false,
  );
  assert.equal(
    isWorkspaceInviteUrl(`${appOrigin}/?tab=chats`, appOrigin),
    false,
  );
});
