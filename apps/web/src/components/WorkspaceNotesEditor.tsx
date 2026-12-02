import { Extension, generateHTML, generateJSON, InputRule } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import Placeholder from "@tiptap/extension-placeholder";
import TaskItem from "@tiptap/extension-task-item";
import TaskList from "@tiptap/extension-task-list";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { marked } from "marked";
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import * as Y from "yjs";
import type { Editor, JSONContent } from "@tiptap/core";
import { realtime } from "../services/realtime.js";

type StoredNotes = {
  version: 2;
  update: string;
  content: JSONContent;
};
type DocxModule = typeof import("docx");

type TaskItemValue = {
  text: string;
  checked: boolean;
};

export type WorkspaceNotesEditorHandle = {
  clear(): void;
  setMarkdown(markdown: string): void;
  setTaskCompletion(text: string, checked: boolean): void;
};

type Props = {
  workspaceId: string | null;
  initialNotes: string;
  onContentChange(content: string): void;
  onTasksChange(tasks: TaskItemValue[]): void;
  onCopy(): void;
};

const REMOTE_ORIGIN = Symbol("remote-workspace-notes");
const NOTE_EXTENSIONS = [
  StarterKit.configure({ undoRedo: false }),
  TaskList,
  TaskItem.configure({ nested: true, HTMLAttributes: { class: "workspace-task-item" } }),
  Placeholder.configure({ placeholder: "Start typing. Everyone sees your notes live." }),
  Extension.create({
    name: "notesMarkdownShortcuts",
    addInputRules() {
      return [
        new InputRule({
          find: /^\s*(?:[-*+]\s+)?\[([ xX])\]\s$/,
          handler: ({ chain, range, match }) => {
            chain()
              .deleteRange(range)
              .toggleTaskList()
              .updateAttributes("taskItem", { checked: match[1]?.toLowerCase() === "x" })
              .run();
          },
        }),
      ];
    },
    addKeyboardShortcuts() {
      return {
        "Mod-Alt-1": () => this.editor.commands.toggleHeading({ level: 1 }),
        "Mod-Alt-2": () => this.editor.commands.toggleHeading({ level: 2 }),
        Escape: () => {
          if (this.editor.isActive("taskList")) return this.editor.commands.liftListItem("taskItem");
          if (this.editor.isActive("bulletList") || this.editor.isActive("orderedList")) {
            return this.editor.commands.liftListItem("listItem");
          }
          return false;
        },
      };
    },
  }),
];

function encodeBase64(value: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let index = 0; index < value.length; index += chunkSize) {
    binary += String.fromCharCode(...value.subarray(index, index + chunkSize));
  }
  return btoa(binary);
}

function decodeBase64(value: string): Uint8Array {
  const binary = atob(value);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function migrationClientId(workspaceId: string, markdown: string): number {
  let high = 0x9e3779b9;
  let low = 0x811c9dc5;
  for (const character of `${workspaceId}\0${markdown}`) {
    const code = character.codePointAt(0) ?? 0;
    high = Math.imul(high ^ code, 0x85ebca6b) >>> 0;
    low = Math.imul(low ^ code, 0x01000193) >>> 0;
  }
  return high * 0x200000 + (low & 0x1fffff) || 1;
}

function readStoredNotes(notes: string): StoredNotes | null {
  try {
    const parsed = JSON.parse(notes) as Partial<StoredNotes>;
    if (
      parsed.version === 2 &&
      typeof parsed.update === "string" &&
      parsed.content?.type === "doc"
    ) {
      return parsed as StoredNotes;
    }
  } catch {
    return null;
  }
  return null;
}

export function hasVisibleNotes(notes: string): boolean {
  const stored = readStoredNotes(notes);
  return stored ? Boolean(textContent(stored.content).trim()) : Boolean(notes.trim());
}

function parseLegacyMarkdown(markdown: string): JSONContent {
  const normalizedMarkdown = markdown
    .replace(/^(\s*)•\s+/gm, "$1- ")
    .replace(/^\s*(?:\*{2,4}|``)\s*$/gm, "");
  const html = marked.parse(normalizedMarkdown, { async: false }) as string;
  const parsed = new DOMParser().parseFromString(html, "text/html");
  for (const list of parsed.querySelectorAll("ul")) {
    const items = Array.from(list.querySelectorAll(":scope > li"));
    const taskItems = items.filter((item) => item.querySelector("input[type=checkbox]"));
    if (taskItems.length === 0) continue;
    list.setAttribute("data-type", "taskList");
    for (const item of items) {
      const checkbox = item.querySelector<HTMLInputElement>("input[type=checkbox]");
      item.setAttribute("data-type", "taskItem");
      item.setAttribute("data-checked", String(Boolean(checkbox?.checked)));
      item.querySelectorAll("input, label").forEach((element) => element.remove());
    }
  }
  return generateJSON(parsed.body.innerHTML, NOTE_EXTENSIONS);
}

function serializeInline(nodes: JSONContent[] = []): string {
  return nodes.map((node) => {
    if (node.type === "hardBreak") return "  \n";
    const rawText = node.text ?? "";
    const whitespace = /^(\s*)([\s\S]*?)(\s*)$/.exec(rawText);
    const leading = whitespace?.[1] ?? "";
    const trailing = whitespace?.[3] ?? "";
    let text = whitespace?.[2] ?? rawText;
    for (const mark of node.marks ?? []) {
      if (mark.type === "bold") text = `**${text}**`;
      if (mark.type === "italic") text = `*${text}*`;
      if (mark.type === "strike") text = `~~${text}~~`;
      if (mark.type === "code") text = `\`${text}\``;
      if (mark.type === "link") text = `[${text}](${String(mark.attrs?.href ?? "")})`;
    }
    return `${leading}${text}${trailing}`;
  }).join("");
}

export function notesToMarkdown(document: JSONContent): string {
  const render = (node: JSONContent, depth = 0): string => {
    if (node.type === "text" || node.type === "hardBreak") return serializeInline([node]);
    const children = node.content ?? [];
    switch (node.type) {
      case "heading":
        return `${"#".repeat(Math.max(1, Math.min(6, Number(node.attrs?.level) || 1)))} ${serializeInline(children)}`;
      case "paragraph":
        return serializeInline(children);
      case "codeBlock":
        return `\`\`\`${String(node.attrs?.language ?? "")}\n${children.map((child) => child.text ?? "").join("")}\n\`\`\``;
      case "bulletList":
      case "orderedList":
      case "taskList":
        return children.map((item, index) => {
          const itemText = (item.content ?? [])
            .map((child) => child.type === "paragraph"
              ? serializeInline(child.content)
              : render(child, depth + 1))
            .join("\n");
          const prefix = node.type === "taskList"
            ? `- [${item.attrs?.checked ? "x" : " "}] `
            : node.type === "orderedList"
              ? `${Number(node.attrs?.start ?? 1) + index}. `
              : "- ";
          return `${"  ".repeat(depth)}${prefix}${itemText}`;
        }).join("\n");
      case "listItem":
      case "taskItem":
        return children.map((child) => render(child, depth)).join("\n");
      case "blockquote":
        return children.map((child) => render(child, depth)).join("\n").split("\n").map((line) => `> ${line}`).join("\n");
      case "horizontalRule":
        return "---";
      default:
        return children.map((child) => render(child, depth)).join("");
    }
  };
  return (document.content ?? []).map((node) => render(node)).filter(Boolean).join("\n\n");
}

function collectTaskItems(document: JSONContent): TaskItemValue[] {
  const tasks: TaskItemValue[] = [];
  const visit = (node: JSONContent) => {
    if (node.type === "taskItem") {
      tasks.push({ text: (node.content ?? []).map((child) =>
        child.type === "paragraph" ? visibleInline(child.content) : child.text ?? ""
      ).join("").trim(), checked: Boolean(node.attrs?.checked) });
      return;
    }
    node.content?.forEach(visit);
  };
  visit(document);
  return tasks.filter((task) => task.text);
}

export function normalizeTaskItemText(
  text: string,
  currentChecked: boolean,
): { text: string; checked: boolean; removedPrefixLength: number } {
  let removedPrefixLength = 0;
  let checked = currentChecked;
  while (true) {
    const marker = /^\s*(?:[-*+]\s+)?\[([ xX])\]\s+/.exec(text.slice(removedPrefixLength));
    if (!marker) break;
    removedPrefixLength += marker[0].length;
    checked = marker[1]?.toLowerCase() === "x";
  }
  return {
    text: text.slice(removedPrefixLength),
    checked,
    removedPrefixLength,
  };
}

function removeTaskMarkdownMarkers(editor: Editor): void {
  editor.commands.command(({ tr, state }) => {
    const markers: Array<{ position: number; length: number; checked: boolean }> = [];
    state.doc.descendants((node, position) => {
      if (node.type.name !== "taskItem" || node.firstChild?.type.name !== "paragraph") return;
      const marker = normalizeTaskItemText(node.firstChild.textContent, Boolean(node.attrs.checked));
      if (marker.removedPrefixLength) {
        markers.push({
          position,
          length: marker.removedPrefixLength,
          checked: marker.checked,
        });
      }
    });
    for (const marker of markers.reverse()) {
      tr.delete(marker.position + 2, marker.position + 2 + marker.length);
      const task = tr.doc.nodeAt(marker.position);
      if (task?.type.name === "taskItem" && Boolean(task.attrs.checked) !== marker.checked) {
        tr.setNodeMarkup(marker.position, undefined, { ...task.attrs, checked: marker.checked });
      }
    }
    return markers.length > 0;
  });
}

function visibleInline(nodes: JSONContent[] = []): string {
  return nodes.map((node) =>
    node.type === "hardBreak" ? "\n" : node.text ?? ""
  ).join("");
}

function textContent(document: JSONContent): string {
  const parts: string[] = [];
  const visit = (node: JSONContent) => {
    if (node.type === "text") parts.push(node.text ?? "");
    if (node.type === "hardBreak" || node.type === "paragraph" || node.type === "heading" || node.type === "listItem" || node.type === "taskItem") {
      if (parts.length && parts[parts.length - 1] !== "\n") parts.push("\n");
    }
    node.content?.forEach(visit);
  };
  visit(document);
  return parts.join("").replace(/\n+$/, "");
}

function inlineDocxRuns(nodes: JSONContent[] = [], docx: DocxModule): InstanceType<DocxModule["TextRun"]>[] {
  return nodes.flatMap((node) => {
    if (node.type === "hardBreak") return [new docx.TextRun({ break: 1 })];
    if (node.type !== "text") return [];
    const marks = new Set((node.marks ?? []).map((mark) => mark.type));
    return [new docx.TextRun({
      text: node.text ?? "",
      bold: marks.has("bold"),
      italics: marks.has("italic"),
      strike: marks.has("strike"),
      font: marks.has("code") ? "Consolas" : undefined,
      shading: marks.has("code") ? { fill: "E8E8E8" } : undefined,
    })];
  });
}

function createDocxParagraphs(document: JSONContent, docx: DocxModule): InstanceType<DocxModule["Paragraph"]>[] {
  const paragraphs: InstanceType<DocxModule["Paragraph"]>[] = [];
  const visit = (node: JSONContent, listType?: "bullet" | "number" | "task") => {
    const children = node.content ?? [];
    switch (node.type) {
      case "paragraph":
        paragraphs.push(new docx.Paragraph({
          children: inlineDocxRuns(children, docx),
          bullet: listType === "bullet" || listType === "task" ? { level: 0 } : undefined,
          numbering: listType === "number" ? { reference: "notes-numbered", level: 0 } : undefined,
        }));
        break;
      case "heading": {
        const level = Number(node.attrs?.level);
        paragraphs.push(new docx.Paragraph({
          heading: level === 1 ? docx.HeadingLevel.HEADING_1 : level === 2 ? docx.HeadingLevel.HEADING_2 : docx.HeadingLevel.HEADING_3,
          children: inlineDocxRuns(children, docx),
        }));
        break;
      }
      case "codeBlock":
        paragraphs.push(new docx.Paragraph({
          children: children.map((child) => new docx.TextRun({
            text: child.text ?? "",
            font: "Consolas",
            shading: { fill: "E8E8E8" },
          })),
        }));
        break;
      case "bulletList":
      case "orderedList":
      case "taskList":
        children.forEach((child) => {
          if (child.type === "taskItem") {
            const checked = Boolean(child.attrs?.checked);
            const content = child.content ?? [];
            paragraphs.push(new docx.Paragraph({
              bullet: { level: 0 },
              children: [
                new docx.TextRun({ text: checked ? "[x] " : "[ ] " }),
                ...content.flatMap((paragraph) => inlineDocxRuns(paragraph.content, docx)),
              ],
            }));
          } else {
            (child.content ?? []).forEach((paragraph) => {
              if (paragraph.type === "paragraph") {
                paragraphs.push(new docx.Paragraph({
                  bullet: node.type === "bulletList" ? { level: 0 } : undefined,
                  numbering: node.type === "orderedList" ? { reference: "notes-numbered", level: 0 } : undefined,
                  children: inlineDocxRuns(paragraph.content, docx),
                }));
              }
            });
          }
        });
        break;
      case "blockquote":
        children.forEach((child) => paragraphs.push(new docx.Paragraph({
          indent: { left: 720 },
          children: inlineDocxRuns(child.content, docx),
        })));
        break;
      default:
        children.forEach((child) => visit(child, listType));
    }
  };
  (document.content ?? []).forEach((node) => visit(node));
  return paragraphs.length ? paragraphs : [new docx.Paragraph("")];
}

const WorkspaceNotesEditor = forwardRef<WorkspaceNotesEditorHandle, Props>(
  function WorkspaceNotesEditor({ workspaceId, initialNotes, onContentChange, onTasksChange, onCopy }, forwardedRef) {
    const documentRef = useRef<Y.Doc | null>(null);
    if (!documentRef.current) documentRef.current = new Y.Doc();
    const ydoc = documentRef.current;
    const editorRef = useRef<ReturnType<typeof useEditor>>(null);
    const callbacksRef = useRef({ onContentChange, onTasksChange });
    const initialNotesRef = useRef(initialNotes);
    const normalizingTaskRef = useRef(false);
    callbacksRef.current = { onContentChange, onTasksChange };
    const [activeState, setActiveState] = useState(0);
    const [exportOpen, setExportOpen] = useState(false);
    const [plainText, setPlainText] = useState("");
    const [wordCount, setWordCount] = useState(0);

    const editor = useEditor({
      extensions: [
        ...NOTE_EXTENSIONS,
        Collaboration.configure({ document: ydoc }),
      ],
      editorProps: {
        attributes: {
          class: "notes-editor-content",
          "aria-label": "Shared notes editor",
        },
      },
      onSelectionUpdate: () => setActiveState((value) => value + 1),
      onUpdate: ({ editor: currentEditor }) => {
        setActiveState((value) => value + 1);
        if (!normalizingTaskRef.current) {
          normalizingTaskRef.current = true;
          try {
            removeTaskMarkdownMarkers(currentEditor);
          } finally {
            normalizingTaskRef.current = false;
          }
        }
        const json = currentEditor.getJSON();
        const text = currentEditor.getText();
        setPlainText(text);
        setWordCount(text.trim() ? text.trim().split(/\s+/).length : 0);
        callbacksRef.current.onTasksChange(collectTaskItems(json));
      },
      immediatelyRender: false,
    }, [workspaceId]);
    editorRef.current = editor;

    useEffect(() => {
      if (!editor) return;
      let disposed = false;
      let pending: Uint8Array[] = [];
      let sendTimer: number | null = null;
      const emitSnapshot = () => {
        sendTimer = null;
        if (disposed || !editorRef.current) return;
        const currentEditor = editorRef.current;
        const json = currentEditor.getJSON();
        const snapshot: StoredNotes = {
          version: 2,
          update: encodeBase64(Y.encodeStateAsUpdate(ydoc)),
          content: json,
        };
        callbacksRef.current.onContentChange(JSON.stringify(snapshot));
        if (workspaceId && pending.length) {
          realtime.send("collab:notes", {
            workspaceId,
            version: 2,
            update: encodeBase64(Y.mergeUpdates(pending)),
            content: json,
          });
        }
        pending = [];
        const text = currentEditor.getText();
        setPlainText(text);
        setWordCount(text.trim() ? text.trim().split(/\s+/).length : 0);
        callbacksRef.current.onTasksChange(collectTaskItems(json));
      };
      const onUpdate = (update: Uint8Array, origin: unknown) => {
        if (origin === REMOTE_ORIGIN) {
          if (sendTimer === null) sendTimer = window.setTimeout(emitSnapshot, 0);
          return;
        }
        pending.push(update);
        if (sendTimer === null) sendTimer = window.setTimeout(emitSnapshot, 30);
      };
      const unsubscribe = realtime.subscribe("collab:notes", (payload: any) => {
        if (payload?.workspaceId !== workspaceId) return;
        if (payload.version === 2 && typeof payload.update === "string") {
          try {
            Y.applyUpdate(ydoc, decodeBase64(payload.update), REMOTE_ORIGIN);
          } catch (error) {
            console.error("Could not apply a shared Notes update:", error);
          }
          return;
        }
        if (typeof payload.content === "string") {
          editor.commands.setContent(parseLegacyMarkdown(payload.content));
        }
      });
      ydoc.on("update", onUpdate);
      const stored = readStoredNotes(initialNotesRef.current);
      if (stored) {
        try {
          Y.applyUpdate(ydoc, decodeBase64(stored.update), REMOTE_ORIGIN);
        } catch (error) {
          console.error("Could not restore collaborative Notes:", error);
          editor.commands.setContent(stored.content);
        }
      } else {
        if (workspaceId) {
          ydoc.clientID = migrationClientId(workspaceId, initialNotesRef.current);
        }
        editor.commands.setContent(parseLegacyMarkdown(initialNotesRef.current));
        if (workspaceId) {
          const uniqueClient = new Y.Doc();
          ydoc.clientID = uniqueClient.clientID;
          uniqueClient.destroy();
        }
      }
      removeTaskMarkdownMarkers(editor);
      const json = editor.getJSON();
      const text = editor.getText();
      setPlainText(text);
      setWordCount(text.trim() ? text.trim().split(/\s+/).length : 0);
      callbacksRef.current.onContentChange(JSON.stringify({
        version: 2,
        update: encodeBase64(Y.encodeStateAsUpdate(ydoc)),
        content: json,
      } satisfies StoredNotes));
      callbacksRef.current.onTasksChange(collectTaskItems(json));

      return () => {
        disposed = true;
        if (sendTimer !== null) window.clearTimeout(sendTimer);
        unsubscribe();
        ydoc.off("update", onUpdate);
      };
    }, [editor, workspaceId, ydoc]);

    useImperativeHandle(forwardedRef, () => ({
      clear() {
        editorRef.current?.commands.clearContent();
      },
      setMarkdown(markdown) {
        editorRef.current?.commands.setContent(parseLegacyMarkdown(markdown));
      },
      setTaskCompletion(text, checked) {
        const currentEditor = editorRef.current;
        if (!currentEditor) return;
        currentEditor.commands.command(({ tr, state }) => {
          let changed = false;
          state.doc.descendants((node, position) => {
            if (node.type.name !== "taskItem" || node.textContent.trim() !== text.trim()) return;
            if (Boolean(node.attrs.checked) === checked) return;
            tr.setNodeMarkup(position, undefined, { ...node.attrs, checked });
            changed = true;
            return false;
          });
          return changed;
        });
      },
    }), []);

    const content = editor?.getJSON();
    const exportHtml = useMemo(() => content ? generateHTML(content, NOTE_EXTENSIONS) : "", [content, activeState]);

    const insertInline = (type: "bold" | "italic" | "code") => {
      if (!editor) return;
      const chain = editor.chain().focus();
      if (type === "bold") chain.toggleBold().run();
      if (type === "italic") chain.toggleItalic().run();
      if (type === "code") chain.toggleCode().run();
    };

    const downloadFile = useCallback((blob: Blob, extension: string) => {
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `connectsphere-notes-${new Date().toISOString().slice(0, 10)}.${extension}`;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    }, []);

    const copyRichText = async () => {
      const plain = editor?.getText() ?? "";
      try {
        if (navigator.clipboard?.write && typeof ClipboardItem !== "undefined") {
          await navigator.clipboard.write([new ClipboardItem({
            "text/html": new Blob([exportHtml], { type: "text/html" }),
            "text/plain": new Blob([plain], { type: "text/plain" }),
          })]);
        } else if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(plain);
        } else {
          throw new Error("Clipboard access is unavailable in this browser.");
        }
        onCopy();
      } catch (error) {
        console.error("Could not copy rich Notes:", error);
      }
    };

    const exportMarkdown = () => downloadFile(
      new Blob([notesToMarkdown(editor?.getJSON() ?? { type: "doc", content: [] })], { type: "text/markdown;charset=utf-8" }),
      "md",
    );
    const exportHtmlFile = () => downloadFile(
      new Blob([`<!doctype html><meta charset="utf-8"><article>${exportHtml}</article>`], { type: "text/html;charset=utf-8" }),
      "html",
    );
    const exportDocx = async () => {
      const docx = await import("docx");
      const document = new docx.Document({
        numbering: {
          config: [{
            reference: "notes-numbered",
            levels: [{
              level: 0,
              format: "decimal",
              text: "%1.",
              alignment: "start",
              style: { paragraph: { indent: { left: 720, hanging: 360 } } },
            }],
          }],
        },
        sections: [{ children: createDocxParagraphs(editor?.getJSON() ?? { type: "doc", content: [] }, docx) }],
      });
      downloadFile(await docx.Packer.toBlob(document), "docx");
    };
    const exportPdf = () => {
      const printWindow = window.open("", "_blank");
      if (!printWindow) return;
      printWindow.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>ConnectSphere Notes</title><style>
        body{font:15px/1.6 Arial,sans-serif;color:#111;max-width:850px;margin:40px auto;padding:0 24px}
        h1{font-size:30px}h2{font-size:24px}h3{font-size:20px}
        ul,ol{padding-left:28px}code,pre{font-family:monospace;background:#eee}pre{padding:12px}
        [data-type=taskList]{list-style:none;padding-left:0}[data-type=taskItem] input{margin-right:8px}
        @media print{body{margin:0 auto}}
      </style></head><body>${exportHtml}</body></html>`);
      printWindow.document.close();
      printWindow.onafterprint = () => printWindow.close();
      printWindow.focus();
      printWindow.print();
    };

    return (
      <div className="workspace-notes-editor">
        <div className="notes-toolbar" role="toolbar" aria-label="Notes formatting">
          <button type="button" className={`notes-btn ${editor?.isActive("bold") ? "active" : ""}`} aria-pressed={editor?.isActive("bold") ?? false} title="Bold (Ctrl/Cmd+B)" onMouseDown={(event) => event.preventDefault()} onClick={() => insertInline("bold")}><b>B</b></button>
          <button type="button" className={`notes-btn ${editor?.isActive("italic") ? "active" : ""}`} aria-pressed={editor?.isActive("italic") ?? false} title="Italic (Ctrl/Cmd+I)" onMouseDown={(event) => event.preventDefault()} onClick={() => insertInline("italic")}><i>I</i></button>
          <button type="button" className={`notes-btn ${editor?.isActive("heading", { level: 1 }) ? "active" : ""}`} aria-pressed={editor?.isActive("heading", { level: 1 }) ?? false} title="Heading 1 (Ctrl/Cmd+Alt+1)" onMouseDown={(event) => event.preventDefault()} onClick={() => editor?.chain().focus().toggleHeading({ level: 1 }).run()}>H1</button>
          <button type="button" className={`notes-btn ${editor?.isActive("heading", { level: 2 }) ? "active" : ""}`} aria-pressed={editor?.isActive("heading", { level: 2 }) ?? false} title="Heading 2 (Ctrl/Cmd+Alt+2)" onMouseDown={(event) => event.preventDefault()} onClick={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()}>H2</button>
          <button type="button" className={`notes-btn ${editor?.isActive("bulletList") || editor?.isActive("orderedList") ? "active" : ""}`} aria-pressed={Boolean(editor?.isActive("bulletList") || editor?.isActive("orderedList"))} title="Bullet list" onMouseDown={(event) => event.preventDefault()} onClick={() => editor?.chain().focus().toggleBulletList().run()}>• List</button>
          <button type="button" className={`notes-btn ${editor?.isActive("taskList") ? "active" : ""}`} aria-pressed={editor?.isActive("taskList") ?? false} title="Task list" onMouseDown={(event) => event.preventDefault()} onClick={() => editor?.chain().focus().toggleTaskList().run()}>☑ Task</button>
          <button type="button" className={`notes-btn ${editor?.isActive("code") ? "active" : ""}`} aria-pressed={editor?.isActive("code") ?? false} title="Inline code" onMouseDown={(event) => event.preventDefault()} onClick={() => insertInline("code")}>&lt;/&gt; Code</button>
          <button type="button" className="notes-btn" title="Insert current date and time" onMouseDown={(event) => event.preventDefault()} onClick={() => editor?.chain().focus().insertContent(new Date().toLocaleString()).run()}>◷ Time</button>
          <span className="notes-count">{wordCount} words · {plainText.length} characters</span>
          <button type="button" className="notes-btn" onClick={() => void copyRichText()} title="Copy rich text">Copy</button>
          <div className="notes-export">
            <button type="button" className="notes-btn" aria-expanded={exportOpen} onClick={() => setExportOpen((open) => !open)}>Export</button>
            {exportOpen && (
              <div className="notes-export-menu" role="menu">
                <button type="button" role="menuitem" onClick={() => { exportHtmlFile(); setExportOpen(false); }}>HTML</button>
                <button type="button" role="menuitem" onClick={() => { exportPdf(); setExportOpen(false); }}>PDF / Print</button>
                <button type="button" role="menuitem" onClick={() => { void exportDocx(); setExportOpen(false); }}>DOCX</button>
                <button type="button" role="menuitem" onClick={() => { exportMarkdown(); setExportOpen(false); }}>Markdown</button>
              </div>
            )}
          </div>
        </div>
        <EditorContent editor={editor} />
      </div>
    );
  },
);

export default WorkspaceNotesEditor;
