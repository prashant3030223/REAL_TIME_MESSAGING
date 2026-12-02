import test from "node:test";
import assert from "node:assert/strict";
import type { JSONContent } from "@tiptap/core";
import {
  hasVisibleNotes,
  normalizeTaskItemText,
  notesToMarkdown,
} from "../../apps/web/src/components/WorkspaceNotesEditor.js";

const formattedDocument: JSONContent = {
  type: "doc",
  content: [
    {
      type: "heading",
      attrs: { level: 1 },
      content: [{ type: "text", text: "Planning", marks: [{ type: "bold" }] }],
    },
    {
      type: "paragraph",
      content: [
        { type: "text", text: "Review" },
        { type: "text", text: " later", marks: [{ type: "italic" }] },
      ],
    },
    {
      type: "bulletList",
      content: [{
        type: "listItem",
        content: [{ type: "paragraph", content: [{ type: "text", text: "Action" }] }],
      }],
    },
    {
      type: "taskList",
      content: [{
        type: "taskItem",
        attrs: { checked: true },
        content: [{ type: "paragraph", content: [{ type: "text", text: "Done" }] }],
      }],
    },
    {
      type: "codeBlock",
      content: [{ type: "text", text: "const ready = true;" }],
    },
  ],
};

test("Workspace Notes Markdown export serializes rich formatting and real tasks", () => {
  assert.equal(notesToMarkdown(formattedDocument), [
    "# **Planning**",
    "Review *later*",
    "- Action",
    "- [x] Done",
    "```\nconst ready = true;\n```",
  ].join("\n\n"));
});

test("Workspace Notes detects visible text in rich documents rather than JSON markup", () => {
  const saved = JSON.stringify({
    version: 2,
    update: "AA==",
    content: formattedDocument,
  });
  const empty = JSON.stringify({
    version: 2,
    update: "AA==",
    content: { type: "doc", content: [{ type: "paragraph" }] },
  });

  assert.equal(hasVisibleNotes(saved), true);
  assert.equal(hasVisibleNotes(empty), false);
  assert.equal(hasVisibleNotes("# Legacy markdown"), true);
});

test("Workspace Notes removes repeated task Markdown markers and keeps the final checkbox state", () => {
  assert.deepEqual(normalizeTaskItemText("- [ ] [x] sjshh", false), {
    text: "sjshh",
    checked: true,
    removedPrefixLength: 10,
  });
});
