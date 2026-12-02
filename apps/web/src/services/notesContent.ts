type NotesNode = {
  type?: string;
  text?: string;
  content?: NotesNode[];
};

function visibleText(document: NotesNode): string {
  const parts: string[] = [];
  const visit = (node: NotesNode) => {
    if (node.type === "text") parts.push(node.text ?? "");
    if (
      node.type === "hardBreak" ||
      node.type === "paragraph" ||
      node.type === "heading" ||
      node.type === "listItem" ||
      node.type === "taskItem"
    ) {
      if (parts.length && parts[parts.length - 1] !== "\n") parts.push("\n");
    }
    node.content?.forEach(visit);
  };
  visit(document);
  return parts.join("").replace(/\n+$/, "");
}

export function hasVisibleNotes(notes: string): boolean {
  try {
    const parsed: unknown = JSON.parse(notes);
    if (
      parsed &&
      typeof parsed === "object" &&
      "version" in parsed &&
      parsed.version === 2 &&
      "update" in parsed &&
      typeof parsed.update === "string" &&
      "content" in parsed &&
      parsed.content &&
      typeof parsed.content === "object" &&
      "type" in parsed.content &&
      parsed.content.type === "doc"
    ) {
      return Boolean(visibleText(parsed.content as NotesNode).trim());
    }
  } catch {
    return Boolean(notes.trim());
  }
  return Boolean(notes.trim());
}
