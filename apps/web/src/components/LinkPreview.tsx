import { useEffect, useRef, useState } from "react";
import { apiFetch as fetch } from "../services/api.js";
import { isWorkspaceInviteUrl } from "../services/workspaceLinks.js";
import type { ReactNode } from "react";
import { X } from "lucide-react";

export type LinkPreview = {
  url: string;
  hostname: string;
  title?: string;
  description?: string;
  thumbnail?: string;
};

const resolvedLinkPreviews = new Map<string, { expiresAt: number; preview: LinkPreview }>();
const pendingLinkPreviews = new Map<string, Promise<LinkPreview>>();

function getLinkPreview(text: string): LinkPreview | null {
  const match = text.match(/https?:\/\/[^\s<>"']+/i);
  if (!match) return null;

  const candidate = match[0].replace(/[),.!?;:]+$/g, "");
  try {
    const url = new URL(candidate);
    if ((url.protocol !== "http:" && url.protocol !== "https:") || !url.hostname) {
      return null;
    }
    return { url: url.href, hostname: url.hostname };
  } catch {
    return null;
  }
}

export function getLinkPreviews(text: string): LinkPreview[] {
  const previews: LinkPreview[] = [];
  const seen = new Set<string>();
  const urlPattern = /https?:\/\/[^\s<>"']+/gi;
  for (const match of text.matchAll(urlPattern)) {
    const candidate = match[0].replace(/[),.!?;:]+$/g, "");
    const preview = getLinkPreview(candidate);
    if (preview && !seen.has(preview.url)) {
      seen.add(preview.url);
      previews.push(preview);
    }
  }
  return previews;
}

function fetchLinkPreview(url: string): Promise<LinkPreview> {
  const cached = resolvedLinkPreviews.get(url);
  if (cached && cached.expiresAt > Date.now()) return Promise.resolve(cached.preview);
  if (cached) resolvedLinkPreviews.delete(url);

  const pending = pendingLinkPreviews.get(url);
  if (pending) return pending;

  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 4_000);
  const request = fetch(`/api/link-previews?url=${encodeURIComponent(url)}`, {
    signal: controller.signal,
  })
    .then(async (response) => {
      if (!response.ok) throw new Error("Could not load preview metadata.");
      const body = await response.json() as { preview?: LinkPreview };
      if (
        !body.preview ||
        typeof body.preview.title !== "string" ||
        typeof body.preview.description !== "string"
      ) {
        throw new Error("Preview metadata was invalid.");
      }
      if (resolvedLinkPreviews.size >= 100) {
        const oldestUrl = resolvedLinkPreviews.keys().next().value;
        if (oldestUrl) resolvedLinkPreviews.delete(oldestUrl);
      }
      resolvedLinkPreviews.set(url, {
        expiresAt: Date.now() + 10 * 60 * 1000,
        preview: body.preview,
      });
      return body.preview;
    })
    .finally(() => {
      window.clearTimeout(timeout);
      pendingLinkPreviews.delete(url);
    });
  pendingLinkPreviews.set(url, request);
  return request;
}

export function renderMessageLinks(text: string): ReactNode {
  const urlPattern = /https?:\/\/[^\s<>"']+/gi;
  const nodes: ReactNode[] = [];
  let lastIndex = 0;

  for (const match of text.matchAll(urlPattern)) {
    const rawUrl = match[0];
    const urlIndex = match.index ?? 0;
    const linkText = rawUrl.replace(/[),.!?;:]+$/g, "");
    const preview = getLinkPreview(linkText);
    if (!preview) continue;

    if (urlIndex > lastIndex) nodes.push(text.slice(lastIndex, urlIndex));
    nodes.push(
      <a
        key={`${urlIndex}-${preview.url}`}
        className="message-link"
        href={preview.url}
        target={
          typeof window !== "undefined" && isWorkspaceInviteUrl(preview.url, window.location.origin)
            ? "_self"
            : "_blank"
        }
        rel="noopener noreferrer"
      >
        {linkText}
      </a>,
    );
    const trailingPunctuation = rawUrl.slice(linkText.length);
    if (trailingPunctuation) nodes.push(trailingPunctuation);
    lastIndex = urlIndex + rawUrl.length;
  }

  if (lastIndex === 0) return text;
  if (lastIndex < text.length) nodes.push(text.slice(lastIndex));
  return nodes;
}

export function LinkPreviewCard({
  preview,
  className,
  onDismiss,
  onSizeChange,
}: {
  preview: LinkPreview;
  className: string;
  onDismiss?: () => void;
  onSizeChange?: () => void;
}) {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [metadata, setMetadata] = useState<LinkPreview | null>(null);
  const [previewUnavailable, setPreviewUnavailable] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);

  useEffect(() => {
    let active = true;
    setMetadata(null);
    setPreviewUnavailable(false);
    const loadPreview = () => {
      setPreviewLoading(true);
      void fetchLinkPreview(preview.url)
        .then(
          (result) => {
            if (active) setMetadata(result);
          },
          () => {
            if (active) setPreviewUnavailable(true);
          },
        )
        .finally(() => {
          if (active) {
            setPreviewLoading(false);
            onSizeChange?.();
          }
        });
    };

    const element = cardRef.current;
    if (element && "IntersectionObserver" in window) {
      const observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            observer.disconnect();
            loadPreview();
          }
        },
        { rootMargin: "200px" },
      );
      observer.observe(element);
      return () => {
        active = false;
        observer.disconnect();
      };
    }

    loadPreview();
    return () => {
      active = false;
    };
  }, [onSizeChange, preview.url]);

  const thumbnail =
    metadata?.thumbnail && /^data:image\/(?:jpeg|png|webp|gif);base64,/i.test(metadata.thumbnail)
      ? metadata.thumbnail
      : undefined;

  return (
    <div ref={cardRef} className={`link-preview-card ${className}`} aria-busy={previewLoading}>
      {thumbnail && (
        <img
          className="link-preview-thumbnail"
          src={thumbnail}
          alt=""
          loading="lazy"
          onLoad={onSizeChange}
        />
      )}
      <div className="link-preview-copy">
        <strong className="link-preview-title">{metadata?.title || preview.hostname}</strong>
        {metadata?.description && <span className="link-preview-description">{metadata.description}</span>}
        <a
          className="link-preview-url"
          href={preview.url}
          target={
            typeof window !== "undefined" && isWorkspaceInviteUrl(preview.url, window.location.origin)
              ? "_self"
              : "_blank"
          }
          rel="noopener noreferrer"
        >
          {preview.url}
        </a>
        <span className="link-preview-host">{preview.hostname}</span>
        {previewUnavailable && <span className="link-preview-status">Preview details unavailable</span>}
      </div>
      {onDismiss && (
        <button
          type="button"
          className="link-preview-dismiss"
          onClick={onDismiss}
          aria-label="Dismiss link previews"
          title="Dismiss previews for this message"
        >
          <X size={17} />
        </button>
      )}
    </div>
  );
}
