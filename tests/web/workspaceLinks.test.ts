import test from "node:test";
import assert from "node:assert/strict";
import {
  clearWorkspaceDeepLink,
  isWorkspaceDeepLink,
  isWorkspaceInviteUrl,
} from "../../apps/web/src/services/workspaceLinks.js";

test("recognizes workspace links from query parameters and the workspace hash", () => {
  assert.equal(isWorkspaceDeepLink("?workspaceId=workspace-1", ""), true);
  assert.equal(isWorkspaceDeepLink("?workspace", ""), true);
  assert.equal(isWorkspaceDeepLink("?tab=workspace", ""), true);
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

test("clears workspace routing markers when navigating away", () => {
  const url = new URL("https://connect-sphere.example/?workspaceId=workspace-1&tab=workspace&keep=1#workspace");

  assert.equal(clearWorkspaceDeepLink(url), true);
  assert.equal(url.searchParams.has("workspaceId"), false);
  assert.equal(url.searchParams.has("tab"), false);
  assert.equal(url.searchParams.get("keep"), "1");
  assert.equal(url.hash, "");
});
