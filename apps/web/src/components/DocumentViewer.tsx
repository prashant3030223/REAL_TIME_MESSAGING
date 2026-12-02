import React, { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch as fetch } from "../services/api.js";
import { PDFDocument } from "pdf-lib";
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy } from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { realtime } from "../services/realtime.js";
import type { DocumentAnnotation, DocumentAnnotationEvent } from "../services/types.js";
import "./DocumentViewer.css";

GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

type DocumentViewerProps = {
  conversationId: string;
  attachmentId: string;
  url: string;
  fileName: string;
  currentUserId: string | null;
  onClose: () => void;
};

type NormalizedPoint = { x: number; y: number };

function clamp(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function annotationRoute(conversationId: string, attachmentId: string): string {
  return `/api/conversations/${encodeURIComponent(conversationId)}/attachments/${encodeURIComponent(attachmentId)}/annotations`;
}

function addUniqueAnnotation(
  current: DocumentAnnotation[],
  annotation: DocumentAnnotation,
): DocumentAnnotation[] {
  const updated = current.some((item) => item.id === annotation.id)
    ? current.map((item) => item.id === annotation.id ? annotation : item)
    : [...current, annotation];
  return updated.sort((a, b) =>
    a.pageNumber - b.pageNumber || Date.parse(a.createdAt) - Date.parse(b.createdAt)
  );
}

function wrapCanvasText(context: CanvasRenderingContext2D, text: string, width: number): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (line && context.measureText(candidate).width > width) {
      lines.push(line);
      line = word;
    } else {
      line = candidate;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function drawAnnotationsOnCanvas(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  annotations: DocumentAnnotation[],
  scale: number,
) {
  for (const annotation of annotations) {
    const x = annotation.x * width;
    const y = annotation.y * height;
    if (annotation.kind === "highlight") {
      context.globalAlpha = 0.3;
      context.fillStyle = annotation.color;
      context.fillRect(x, y, annotation.width * width, annotation.height * height);
      context.globalAlpha = 1;
      context.strokeStyle = annotation.color;
      context.lineWidth = Math.max(1, scale);
      context.strokeRect(x, y, annotation.width * width, annotation.height * height);
      continue;
    }

    const radius = 7 * scale;
    context.beginPath();
    context.arc(x, y, radius, 0, Math.PI * 2);
    context.fillStyle = annotation.color;
    context.fill();
    context.lineWidth = scale;
    context.strokeStyle = "#ffffff";
    context.stroke();

    const padding = 6 * scale;
    const maxBoxWidth = Math.min(240 * scale, width - padding * 2);
    context.font = `${12 * scale}px sans-serif`;
    const lines = wrapCanvasText(context, annotation.text, maxBoxWidth - padding * 2);
    const lineHeight = 15 * scale;
    const boxWidth = Math.min(
      maxBoxWidth,
      Math.max(100 * scale, ...lines.map((line) => context.measureText(line).width + padding * 2)),
    );
    const boxHeight = lines.length * lineHeight + padding * 2;
    const boxX = Math.max(0, Math.min(width - boxWidth, x + radius + 3 * scale));
    const boxY = Math.max(0, Math.min(height - boxHeight, y + radius + 3 * scale));
    context.fillStyle = "#ffffff";
    context.fillRect(boxX, boxY, boxWidth, boxHeight);
    context.strokeStyle = annotation.color;
    context.lineWidth = scale;
    context.strokeRect(boxX, boxY, boxWidth, boxHeight);
    context.fillStyle = "#17202a";
    lines.forEach((line, index) => {
      context.fillText(line, boxX + padding, boxY + padding + (index + 1) * lineHeight - 3 * scale);
    });
  }
}

export default function DocumentViewer({
  conversationId,
  attachmentId,
  url,
  fileName,
  currentUserId,
  onClose,
}: DocumentViewerProps) {
  const pageContainerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const dragStartRef = useRef<NormalizedPoint | null>(null);
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [pageNumber, setPageNumber] = useState(1);
  const [pageSize, setPageSize] = useState<{ width: number; height: number } | null>(null);
  const [availableWidth, setAvailableWidth] = useState(760);
  const [zoom, setZoom] = useState(1);
  const [loadProgress, setLoadProgress] = useState<number | null>(null);
  const [annotations, setAnnotations] = useState<DocumentAnnotation[]>([]);
  const [tool, setTool] = useState<"comment" | "highlight">("comment");
  const [commentText, setCommentText] = useState("");
  const [editingAnnotationId, setEditingAnnotationId] = useState<string | null>(null);
  const [editText, setEditText] = useState("");
  const [selection, setSelection] = useState<{ start: NormalizedPoint; end: NormalizedPoint } | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingAnnotations, setLoadingAnnotations] = useState(true);
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [annotationError, setAnnotationError] = useState<string | null>(null);

  const annotationsForPage = annotations.filter((annotation) => annotation.pageNumber === pageNumber);

  const receiveAnnotation = useCallback((annotation: DocumentAnnotation) => {
    setAnnotations((current) => addUniqueAnnotation(current, annotation));
  }, []);
  const removeAnnotation = useCallback((annotationId: string) => {
    setAnnotations((current) => current.filter((annotation) => annotation.id !== annotationId));
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  useEffect(() => {
    let cancelled = false;
    let loadedSuccessfully = false;
    let loadingTask: ReturnType<typeof getDocument> | undefined;
    setLoading(true);
    setLoadProgress(null);
    setError(null);
    setPdf(null);
    void (async () => {
      try {
        loadingTask = getDocument({
          url,
          withCredentials: true,
          disableStream: true,
          disableAutoFetch: true,
        });
        loadingTask.onProgress = ({ loaded, total }: { loaded: number; total: number }) => {
          if (!cancelled && total > 0) setLoadProgress(Math.min(100, Math.round((loaded / total) * 100)));
        };
        const loadedPdf = await loadingTask.promise;
        if (cancelled) {
          await loadingTask.destroy();
          return;
        }
        setPdf(loadedPdf);
        loadedSuccessfully = true;
      } catch (loadError) {
        if (!cancelled) {
          setError(loadError instanceof Error ? loadError.message : "Could not open this PDF.");
        }
      } finally {
        if (!cancelled) {
          if (loadedSuccessfully) setLoadProgress(100);
          setLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
      if (loadingTask) void loadingTask.destroy();
    };
  }, [url]);

  useEffect(() => {
    let cancelled = false;
    const route = annotationRoute(conversationId, attachmentId);
    setLoadingAnnotations(true);
    setAnnotationError(null);
    setAnnotations([]);
    void fetch(route, { credentials: "same-origin" })
      .then(async (response) => {
        const result = await response.json() as { annotations?: DocumentAnnotation[]; error?: { message?: string } };
        const loadedAnnotations = result.annotations;
        if (!response.ok || !Array.isArray(loadedAnnotations)) {
          throw new Error(result.error?.message || "Could not load document annotations.");
        }
        if (!cancelled) {
          setAnnotations((current) => loadedAnnotations.reduce(addUniqueAnnotation, current));
        }
      })
      .catch((loadError: unknown) => {
        if (!cancelled) {
          setAnnotationError(loadError instanceof Error ? loadError.message : "Could not load document annotations.");
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingAnnotations(false);
      });

    return () => {
      cancelled = true;
    };
  }, [conversationId, attachmentId]);

  useEffect(() => realtime.subscribe("doc:annotation", (payload: DocumentAnnotationEvent) => {
    if (!payload || payload.conversationId !== conversationId || payload.attachmentId !== attachmentId) return;
    if (payload.action === "delete") {
      removeAnnotation(payload.annotationId);
    } else if (payload.annotation) {
      receiveAnnotation(payload.annotation);
    }
  }), [attachmentId, conversationId, receiveAnnotation, removeAnnotation]);

  useEffect(() => {
    const element = pageContainerRef.current;
    if (!element) return;
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width;
      if (width) setAvailableWidth(Math.max(280, width - 32));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!pdf) return;
    let cancelled = false;
    let renderTask: ReturnType<Awaited<ReturnType<PDFDocumentProxy["getPage"]>>["render"]> | undefined;
    setPageSize(null);
    void (async () => {
      try {
        const page = await pdf.getPage(pageNumber);
        const unitViewport = page.getViewport({ scale: 1 });
        const fitScale = Math.min(1.5, availableWidth / unitViewport.width);
        const scale = Math.min(
          3,
          fitScale * zoom,
          4096 / unitViewport.width,
          4096 / unitViewport.height,
        );
        const viewport = page.getViewport({ scale });
        const canvas = canvasRef.current;
        const context = canvas?.getContext("2d", { alpha: false });
        if (!canvas || !context || cancelled) return;
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        canvas.style.width = `${viewport.width}px`;
        canvas.style.height = `${viewport.height}px`;
        renderTask = page.render({ canvas, canvasContext: context, viewport });
        await renderTask.promise;
        if (!cancelled) setPageSize({ width: viewport.width, height: viewport.height });
      } catch (renderError) {
        if (!cancelled) {
          setError(renderError instanceof Error ? renderError.message : "Could not render this PDF page.");
        }
      }
    })();
    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [availableWidth, pageNumber, pdf, zoom]);

  const pointFromEvent = (event: React.PointerEvent<SVGSVGElement>): NormalizedPoint => {
    const bounds = event.currentTarget.getBoundingClientRect();
    return {
      x: clamp((event.clientX - bounds.left) / bounds.width),
      y: clamp((event.clientY - bounds.top) / bounds.height),
    };
  };

  const saveAnnotation = async (annotation: Omit<DocumentAnnotation, "id" | "conversationId" | "attachmentId" | "authorId" | "authorName" | "createdAt">) => {
    setSaving(true);
    setAnnotationError(null);
    try {
      const response = await fetch(annotationRoute(conversationId, attachmentId), {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...annotation, id: crypto.randomUUID() }),
      });
      const result = await response.json() as { annotation?: DocumentAnnotation; error?: { message?: string } };
      if (!response.ok || !result.annotation) {
        throw new Error(result.error?.message || "Could not save this annotation.");
      }
      receiveAnnotation(result.annotation);
      return true;
    } catch (saveError) {
      setAnnotationError(saveError instanceof Error ? saveError.message : "Could not save this annotation.");
      return false;
    } finally {
      setSaving(false);
    }
  };

  const updateAnnotation = async (annotationId: string) => {
    if (!editText.trim() || saving) return;
    setSaving(true);
    setAnnotationError(null);
    try {
      const response = await fetch(`${annotationRoute(conversationId, attachmentId)}/${encodeURIComponent(annotationId)}`, {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: editText.trim() }),
      });
      const result = await response.json() as { annotation?: DocumentAnnotation; error?: { message?: string } };
      if (!response.ok || !result.annotation) {
        throw new Error(result.error?.message || "Could not update this comment.");
      }
      receiveAnnotation(result.annotation);
      setEditingAnnotationId(null);
      setEditText("");
    } catch (updateError) {
      setAnnotationError(updateError instanceof Error ? updateError.message : "Could not update this comment.");
    } finally {
      setSaving(false);
    }
  };

  const deleteAnnotation = async (annotationId: string) => {
    if (saving || !window.confirm("Delete this annotation for everyone?")) return;
    setSaving(true);
    setAnnotationError(null);
    try {
      const response = await fetch(`${annotationRoute(conversationId, attachmentId)}/${encodeURIComponent(annotationId)}`, {
        method: "DELETE",
        credentials: "same-origin",
      });
      const result = await response.json() as { deleted?: boolean; error?: { message?: string } };
      if (!response.ok || !result.deleted) {
        throw new Error(result.error?.message || "Could not delete this annotation.");
      }
      removeAnnotation(annotationId);
      if (editingAnnotationId === annotationId) {
        setEditingAnnotationId(null);
        setEditText("");
      }
    } catch (deleteError) {
      setAnnotationError(deleteError instanceof Error ? deleteError.message : "Could not delete this annotation.");
    } finally {
      setSaving(false);
    }
  };

  const handlePointerDown = (event: React.PointerEvent<SVGSVGElement>) => {
    if (saving || loadingAnnotations) return;
    const point = pointFromEvent(event);
    if (tool === "comment") {
      if (!commentText.trim()) {
        setAnnotationError("Write a comment before placing it on the page.");
        return;
      }
      dragStartRef.current = point;
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    dragStartRef.current = point;
    setSelection({ start: point, end: point });
  };

  const handlePointerMove = (event: React.PointerEvent<SVGSVGElement>) => {
    if (tool !== "highlight") return;
    const start = dragStartRef.current;
    if (!start) return;
    setSelection({ start, end: pointFromEvent(event) });
  };

  const handlePointerUp = async (event: React.PointerEvent<SVGSVGElement>) => {
    const start = dragStartRef.current;
    if (!start) return;
    const end = pointFromEvent(event);
    dragStartRef.current = null;
    setSelection(null);
    if (tool === "comment") {
      if (Math.hypot(end.x - start.x, end.y - start.y) > 0.01) return;
      const saved = await saveAnnotation({
        pageNumber,
        kind: "comment",
        x: start.x,
        y: start.y,
        width: 0,
        height: 0,
        text: commentText.trim(),
        color: "#e0527a",
      });
      if (saved) setCommentText("");
      return;
    }
    const x = Math.min(start.x, end.x);
    const y = Math.min(start.y, end.y);
    const width = Math.abs(end.x - start.x);
    const height = Math.abs(end.y - start.y);
    if (width < 0.003 || height < 0.003) return;
    await saveAnnotation({
      pageNumber,
      kind: "highlight",
      x,
      y,
      width,
      height,
      text: "",
      color: "#f0ca4d",
    });
  };

  const exportAnnotatedPdf = async () => {
    if (!pdf || exporting) return;
    setExporting(true);
    setAnnotationError(null);
    try {
      const output = await PDFDocument.load(await pdf.getData());
      const pdfPages = output.getPages();
      for (let index = 0; index < pdfPages.length; index += 1) {
        const pageAnnotations = annotations.filter((annotation) => annotation.pageNumber === index + 1);
        if (pageAnnotations.length === 0) continue;
        const page = pdfPages[index];
        if (!page) continue;
        const pageWidth = page.getWidth();
        const pageHeight = page.getHeight();
        const scale = Math.min(2, 4096 / pageWidth, 4096 / pageHeight);
        const canvas = document.createElement("canvas");
        canvas.width = Math.ceil(pageWidth * scale);
        canvas.height = Math.ceil(pageHeight * scale);
        const context = canvas.getContext("2d");
        if (!context) throw new Error("Could not prepare the PDF export.");
        drawAnnotationsOnCanvas(context, canvas.width, canvas.height, pageAnnotations, scale);
        const overlayBlob = await new Promise<Blob | null>((resolve) =>
          canvas.toBlob(resolve, "image/png")
        );
        if (!overlayBlob) throw new Error("Could not encode the PDF annotations.");
        const overlayImage = await output.embedPng(new Uint8Array(await overlayBlob.arrayBuffer()));
        page.drawImage(overlayImage, { x: 0, y: 0, width: pageWidth, height: pageHeight });
      }
      const savedPdf = await output.save();
      const exportBuffer = new ArrayBuffer(savedPdf.byteLength);
      new Uint8Array(exportBuffer).set(savedPdf);
      const exportUrl = URL.createObjectURL(new Blob([exportBuffer], { type: "application/pdf" }));
      const link = document.createElement("a");
      link.href = exportUrl;
      link.download = `${fileName.replace(/\.pdf$/i, "")}-annotated.pdf`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(exportUrl), 1000);
    } catch (exportError) {
      setAnnotationError(exportError instanceof Error ? exportError.message : "Could not export this PDF.");
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="document-viewer-backdrop" role="dialog" aria-modal="true" aria-label={`PDF viewer: ${fileName}`}>
      <section className="document-viewer">
        <header className="document-viewer-header">
          <div className="document-viewer-title">
            <strong>{fileName}</strong>
            <span>{pdf ? `${pageNumber} / ${pdf.numPages}` : "PDF"}</span>
          </div>
          <div className="document-viewer-actions">
            <button
              type="button"
              className="btn ghost"
              onClick={() => void exportAnnotatedPdf()}
              disabled={!pdf || exporting || loadingAnnotations || annotations.length === 0}
            >
              {exporting ? "Exporting…" : "Export annotated PDF"}
            </button>
            <button type="button" className="ibtn" aria-label="Close PDF viewer" onClick={onClose}>×</button>
          </div>
        </header>

        <div className="document-viewer-content">
          <div className="document-viewer-main">
            <div className="document-viewer-page-toolbar">
              <div className="document-viewer-page-controls">
                <button type="button" className="btn ghost" onClick={() => setPageNumber((page) => Math.max(1, page - 1))} disabled={pageNumber <= 1}>
                  Previous
                </button>
                <span className="document-viewer-page-count">Page {pageNumber} of {pdf?.numPages ?? "—"}</span>
                <button type="button" className="btn ghost" onClick={() => setPageNumber((page) => Math.min(pdf?.numPages ?? page, page + 1))} disabled={!pdf || pageNumber >= pdf.numPages}>
                  Next
                </button>
              </div>
              <div className="document-viewer-zoom-controls" role="group" aria-label="PDF zoom controls">
                <button
                  type="button"
                  className="btn ghost"
                  aria-label="Zoom out"
                  title="Zoom out"
                  onClick={() => setZoom((value) => Math.max(0.75, Math.round((value - 0.25) * 100) / 100))}
                  disabled={zoom <= 0.75}
                >
                  −
                </button>
                <span aria-live="polite">{Math.round(zoom * 100)}%</span>
                <button
                  type="button"
                  className="btn ghost"
                  aria-label="Zoom in"
                  title="Zoom in"
                  onClick={() => setZoom((value) => Math.min(2.5, Math.round((value + 0.25) * 100) / 100))}
                  disabled={zoom >= 2.5}
                >
                  +
                </button>
                <button type="button" className="btn ghost" onClick={() => setZoom(1)} disabled={zoom === 1}>
                  Fit
                </button>
              </div>
            </div>
            <div className="document-viewer-page-scroll" ref={pageContainerRef}>
              {loading && (
                <div className="document-viewer-loading" role="status">
                  <span className="document-viewer-spinner" aria-hidden="true" />
                  <span>Loading PDF{loadProgress === null ? "…" : ` · ${loadProgress}%`}</span>
                  {loadProgress !== null && <progress max={100} value={loadProgress} />}
                </div>
              )}
              {error && <p className="document-viewer-error" role="alert">{error}</p>}
              {!loading && !error && (
                <div className="document-viewer-page">
                  <canvas ref={canvasRef} aria-label={`PDF page ${pageNumber}`} />
                  {pageSize && (
                    <svg
                      className={`document-viewer-annotation-layer ${tool === "highlight" ? "highlight-tool" : "comment-tool"}`}
                      viewBox={`0 0 ${pageSize.width} ${pageSize.height}`}
                      style={{ width: pageSize.width, height: pageSize.height }}
                      onPointerDown={handlePointerDown}
                      onPointerMove={handlePointerMove}
                      onPointerUp={(event) => void handlePointerUp(event)}
                      onPointerCancel={() => {
                        dragStartRef.current = null;
                        setSelection(null);
                      }}
                    >
                      {annotationsForPage.map((annotation) => annotation.kind === "highlight" ? (
                        <rect
                          key={annotation.id}
                          x={annotation.x * pageSize.width}
                          y={annotation.y * pageSize.height}
                          width={annotation.width * pageSize.width}
                          height={annotation.height * pageSize.height}
                          fill={annotation.color}
                          fillOpacity="0.28"
                          stroke={annotation.color}
                          strokeWidth="1.5"
                        />
                      ) : (
                        <g key={annotation.id}>
                          <circle
                            cx={annotation.x * pageSize.width}
                            cy={annotation.y * pageSize.height}
                            r="9"
                            fill={annotation.color}
                            stroke="white"
                            strokeWidth="2"
                          />
                          <text
                            x={annotation.x * pageSize.width}
                            y={annotation.y * pageSize.height + 4}
                            textAnchor="middle"
                            fill="white"
                            fontSize="10"
                            fontWeight="bold"
                          >
                            {annotations.indexOf(annotation) + 1}
                          </text>
                        </g>
                      ))}
                      {selection && (
                        <rect
                          x={Math.min(selection.start.x, selection.end.x) * pageSize.width}
                          y={Math.min(selection.start.y, selection.end.y) * pageSize.height}
                          width={Math.abs(selection.end.x - selection.start.x) * pageSize.width}
                          height={Math.abs(selection.end.y - selection.start.y) * pageSize.height}
                          fill="#f0ca4d"
                          fillOpacity="0.28"
                          stroke="#f0ca4d"
                          strokeWidth="1.5"
                        />
                      )}
                    </svg>
                  )}
                </div>
              )}
            </div>
          </div>

          <aside className="document-viewer-sidebar">
            <div className="document-viewer-tools" role="group" aria-label="Annotation tools">
              <button type="button" className={`btn ${tool === "comment" ? "pri" : "ghost"}`} onClick={() => setTool("comment")} aria-pressed={tool === "comment"}>
                Pin comment
              </button>
              <button type="button" className={`btn ${tool === "highlight" ? "pri" : "ghost"}`} onClick={() => setTool("highlight")} aria-pressed={tool === "highlight"}>
                Highlight
              </button>
            </div>
            {tool === "comment" && (
              <label className="document-viewer-comment-input">
                <span>Comment (then click a point on the page)</span>
                <textarea value={commentText} maxLength={1200} onChange={(event) => setCommentText(event.target.value)} />
              </label>
            )}
            {saving && <p className="document-viewer-state">Saving annotation…</p>}
            {loadingAnnotations && <p className="document-viewer-state">Loading shared annotations…</p>}
            {annotationError && <p className="document-viewer-error" role="alert">{annotationError}</p>}
            <h3>Shared annotations</h3>
            <div className="document-viewer-annotation-list">
              {annotations.length === 0 && !loadingAnnotations && <p className="document-viewer-state">No annotations yet.</p>}
              {annotations.map((annotation, index) => (
                <div className="document-viewer-annotation-item" key={annotation.id}>
                  <button
                    type="button"
                    className="document-viewer-annotation-main"
                    onClick={() => setPageNumber(annotation.pageNumber)}
                  >
                    <span className="document-viewer-annotation-badge" style={{ backgroundColor: annotation.color }}>
                      {annotation.kind === "comment" ? index + 1 : "H"}
                    </span>
                    <span>
                      <b>{annotation.kind === "comment" ? annotation.text : "Highlighted passage"}</b>
                      <small>Page {annotation.pageNumber} · {annotation.authorName}</small>
                    </span>
                  </button>
                  {currentUserId === annotation.authorId && (
                    <div className="document-viewer-annotation-actions">
                      {annotation.kind === "comment" && (
                        editingAnnotationId === annotation.id ? (
                          <form
                            className="document-viewer-edit-form"
                            onSubmit={(event) => {
                              event.preventDefault();
                              void updateAnnotation(annotation.id);
                            }}
                          >
                            <textarea
                              value={editText}
                              maxLength={1200}
                              aria-label="Edit comment"
                              onChange={(event) => setEditText(event.target.value)}
                            />
                            <div>
                              <button type="submit" className="btn pri" disabled={saving || !editText.trim()}>Save</button>
                              <button
                                type="button"
                                className="btn ghost"
                                disabled={saving}
                                onClick={() => {
                                  setEditingAnnotationId(null);
                                  setEditText("");
                                }}
                              >
                                Cancel
                              </button>
                            </div>
                          </form>
                        ) : (
                          <button
                            type="button"
                            className="btn ghost"
                            disabled={saving}
                            onClick={() => {
                              setEditingAnnotationId(annotation.id);
                              setEditText(annotation.text);
                            }}
                          >
                            Edit
                          </button>
                        )
                      )}
                      <button
                        type="button"
                        className="btn ghost"
                        disabled={saving}
                        onClick={() => void deleteAnnotation(annotation.id)}
                      >
                        Delete
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </aside>
        </div>
      </section>
    </div>
  );
}
