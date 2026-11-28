import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { IScannerControls } from "@zxing/browser";
import { X, Copy, Check, Camera, RefreshCw, Sparkles, Share2, Download } from "lucide-react";
import type { User } from "../services/types.js";
import { createProfileQrLink, getConnectUsername, normalizeProfileQrUsername } from "../services/profileQr.js";

const QRCodeSVG = lazy(async () => {
  const module = await import("qrcode.react");
  return { default: module.QRCodeSVG };
});

type QrModalProps = {
  isOpen: boolean;
  onClose: () => void;
  currentUser: User;
  onScannedUser?: (username: string) => Promise<string | void> | string | void;
};

function getCameraError(error: unknown): string {
  if (error instanceof DOMException) {
    if (error.name === "NotAllowedError" || error.name === "PermissionDeniedError") {
      return "Camera permission is blocked. Allow camera access in your browser settings and try again.";
    }
    if (error.name === "NotFoundError" || error.name === "DevicesNotFoundError") {
      return "No camera was found on this device.";
    }
    if (error.name === "NotReadableError" || error.name === "TrackStartError") {
      return "The camera is already in use by another app.";
    }
  }
  return error instanceof Error ? error.message : "Could not start the camera. Check browser camera permissions.";
}

function getCameraAvailabilityError(): string | null {
  if (!window.isSecureContext) {
    return "Camera access requires HTTPS. Open ConnectSphere with a secure URL and try again.";
  }
  if (typeof navigator.mediaDevices?.getUserMedia !== "function") {
    return "Camera access is unavailable in this browser. Check browser support and camera permissions.";
  }
  return null;
}

export function QrModal({ isOpen, onClose, currentUser, onScannedUser }: QrModalProps) {
  const [tab, setTab] = useState<"my-code" | "scan">("my-code");
  const [copied, setCopied] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [isScanning, setIsScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [scannedResult, setScannedResult] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const scannerControlsRef = useRef<IScannerControls | null>(null);
  const scanHandledRef = useRef(false);
  const onScannedUserRef = useRef(onScannedUser);
  const onCloseRef = useRef(onClose);
  const qrFrameRef = useRef<HTMLDivElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  onScannedUserRef.current = onScannedUser;
  onCloseRef.current = onClose;

  const normalizedUsername = normalizeProfileQrUsername(currentUser.username);
  const profileLink = normalizedUsername
    ? createProfileQrLink(normalizedUsername, window.location.origin)
    : null;

  useEffect(() => {
    if (isOpen) return;
    setTab("my-code");
    setIsScanning(false);
    setScanError(null);
    setScannedResult(null);
    setActionError(null);
    setActionMessage(null);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCloseRef.current();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || tab !== "scan" || !isScanning || !videoRef.current) return;

    let cancelled = false;
    let controls: IScannerControls | null = null;
    scanHandledRef.current = false;

    async function startCamera() {
      try {
        const availabilityError = getCameraAvailabilityError();
        if (availabilityError) {
          setIsScanning(false);
          setScanError(availabilityError);
          return;
        }

        const { BrowserMultiFormatReader } = await import("@zxing/browser");
        if (cancelled) return;
        const reader = new BrowserMultiFormatReader();
        const startedControls = await reader.decodeFromVideoDevice(
          undefined,
          videoRef.current!,
          (result, _error, activeControls) => {
            if (!result || cancelled || scanHandledRef.current) return;
            scanHandledRef.current = true;
            controls = activeControls;
            scannerControlsRef.current = activeControls;
            activeControls.stop();
            setIsScanning(false);

            const username = getConnectUsername(result.getText(), window.location.origin);
            if (!username) {
              setScanError("This QR code is not a valid ConnectSphere profile.");
              return;
            }

            const connect = onScannedUserRef.current;
            if (!connect) {
              setScanError("Profile connection is unavailable right now.");
              return;
            }

            setScanError(null);
            void Promise.resolve(connect(username))
              .then((message) => setScannedResult(message || `Connected to @${username}`))
              .catch((error: unknown) => {
                setScanError(error instanceof Error ? error.message : "Could not connect to this profile.");
              });
          },
        );
        controls = startedControls;
        if (cancelled || scanHandledRef.current) {
          startedControls.stop();
        } else {
          scannerControlsRef.current = startedControls;
        }
      } catch (error) {
        if (!cancelled) {
          setIsScanning(false);
          setScanError(getCameraError(error));
        }
      }
    }

    void startCamera();
    return () => {
      cancelled = true;
      controls?.stop();
      scannerControlsRef.current?.stop();
      scannerControlsRef.current = null;
    };
  }, [isOpen, isScanning, tab]);

  useEffect(() => () => {
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    scannerControlsRef.current?.stop();
  }, []);

  if (!isOpen) return null;

  async function handleCopy() {
    try {
      if (!profileLink) throw new Error("Set a valid username before sharing your profile QR code.");
      if (!navigator.clipboard?.writeText) {
        throw new Error("Clipboard access is unavailable. Copy the profile link manually.");
      }
      await navigator.clipboard.writeText(profileLink);
      setActionError(null);
      setActionMessage("Invite link copied.");
      setCopied(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 2000);
    } catch (error) {
      setCopied(false);
      setActionMessage(null);
      setActionError(error instanceof Error ? error.message : "Could not copy the profile link.");
    }
  }

  async function handleShare() {
    try {
      if (!profileLink) throw new Error("Set a valid username before sharing your profile QR code.");
      const canShare = typeof navigator.share === "function";
      if (canShare) {
        await navigator.share({
          title: `Connect with ${currentUser.displayName}`,
          text: `Connect with @${currentUser.username} on ConnectSphere`,
          url: profileLink,
        });
      } else if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(profileLink);
      } else {
        throw new Error("Sharing is unavailable. Copy the profile link instead.");
      }
      setActionError(null);
      setActionMessage(canShare ? "Invite link shared." : "Invite link copied. Sharing is unavailable on this device.");
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      setActionMessage(null);
      setActionError(error instanceof Error ? error.message : "Could not share the profile link.");
    }
  }

  async function handleSaveImage() {
    let svgUrl: string | null = null;
    let pngUrl: string | null = null;
    try {
      if (!profileLink) throw new Error("Set a valid username before saving your profile QR code.");
      const svg = qrFrameRef.current?.querySelector("svg");
      if (!svg) throw new Error("The QR code is still loading. Try again in a moment.");

      const svgBlob = new Blob([new XMLSerializer().serializeToString(svg)], {
        type: "image/svg+xml;charset=utf-8",
      });
      svgUrl = URL.createObjectURL(svgBlob);
      const image = new Image();
      image.src = svgUrl;
      await image.decode();

      const canvas = document.createElement("canvas");
      canvas.width = 1024;
      canvas.height = 1024;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Could not prepare the QR image for download.");
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);

      const png = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((blob) => {
          if (blob) resolve(blob);
          else reject(new Error("Could not create the QR image."));
        }, "image/png");
      });
      pngUrl = URL.createObjectURL(png);
      const anchor = document.createElement("a");
      anchor.href = pngUrl;
      anchor.download = `connectsphere-${currentUser.username.replace(/[^a-z0-9_-]/gi, "-") || "profile"}-qr.png`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setActionError(null);
      setActionMessage("QR image downloaded.");
    } catch (error) {
      setActionMessage(null);
      setActionError(error instanceof Error ? error.message : "Could not download the QR image.");
    } finally {
      if (svgUrl) URL.revokeObjectURL(svgUrl);
      if (pngUrl) {
        const downloadedImageUrl = pngUrl;
        window.setTimeout(() => URL.revokeObjectURL(downloadedImageUrl), 1000);
      }
    }
  }

  function startScanning() {
    setScanError(null);
    setScannedResult(null);
    scanHandledRef.current = false;
    setIsScanning(true);
  }

  return createPortal(
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card qr-modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="qr-modal-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="qr-sheet-handle" aria-hidden="true" />
        <div className="qr-modal-header">
          <div>
            <h3 id="qr-modal-title">My QR code</h3>
            <p className="modal-subtitle">Let friends scan to connect with you</p>
          </div>
          <button type="button" className="modal-close-btn" onClick={onClose} aria-label="Close QR code dialog">
            <X size={18} />
          </button>
        </div>

        <div className="qr-tabs" role="tablist" aria-label="Profile QR options">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "my-code"}
            className={`qr-tab ${tab === "my-code" ? "is-active" : ""}`}
            onClick={() => {
              setIsScanning(false);
              setTab("my-code");
            }}
          >
            My code
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "scan"}
            className={`qr-tab ${tab === "scan" ? "is-active" : ""}`}
            onClick={() => {
              setScanError(null);
              setTab("scan");
            }}
          >
            Scan
          </button>
        </div>

        {tab === "my-code" ? (
          <div className="qr-content-pane">
            <div className="qr-frame" ref={qrFrameRef}>
              {profileLink ? (
                <Suspense fallback={<div className="qr-code-loading" role="status">Preparing QR code...</div>}>
                  <QRCodeSVG
                    value={profileLink}
                    size={256}
                    level="H"
                    marginSize={4}
                    title={`Connect with ${currentUser.displayName} on ConnectSphere`}
                  />
                </Suspense>
              ) : (
                <p className="qr-error" role="alert">Set a valid username to create your profile QR code.</p>
              )}
            </div>

            <div className="qr-user-info">
              <h4>{currentUser.displayName}</h4>
              <p className="qr-handle">@{currentUser.username}</p>
              <p className="qr-hint">Scan this code to find and connect with you.</p>
            </div>

            <div className="qr-actions">
              <button type="button" className="qr-main-action" onClick={() => void handleCopy()}>
                {copied ? <Check size={17} /> : <Copy size={17} />}
                <span>{copied ? "Invite link copied" : "Copy invite link"}</span>
              </button>
              <div className="qr-secondary-actions">
                <button type="button" className="qr-secondary-action" onClick={() => void handleShare()}>
                  <Share2 size={16} />
                  <span>Share</span>
                </button>
                <button type="button" className="qr-secondary-action" onClick={() => void handleSaveImage()}>
                  <Download size={16} />
                  <span>Save image</span>
                </button>
              </div>
            </div>
            {actionError && <p className="qr-error" role="alert">{actionError}</p>}
            {actionMessage && <p className="qr-action-message" role="status">{actionMessage}</p>}
          </div>
        ) : (
          <div className="qr-content-pane">
            <div className={`scanner-viewfinder ${isScanning ? "is-scanning" : ""}`}>
              <video
                ref={videoRef}
                className="scanner-video"
                muted
                playsInline
                aria-label="Live camera preview for QR scanning"
              />
              {isScanning ? (
                <>
                  <div className="scanner-corner top-left" />
                  <div className="scanner-corner top-right" />
                  <div className="scanner-corner bottom-left" />
                  <div className="scanner-corner bottom-right" />
                  <div className="scanner-laser" />
                  <p className="scanner-text">Hold the ConnectSphere QR code inside the frame.</p>
                </>
              ) : (
                <p className="scanner-idle-text">Camera preview will appear here when scanning starts.</p>
              )}
            </div>

            {scanError && <p className="qr-error" role="alert">{scanError}</p>}
            {scannedResult && (
              <div className="scanned-success-box" role="status">
                <Sparkles size={18} className="text-success" />
                <span>{scannedResult}</span>
              </div>
            )}

            <button
              type="button"
              className="primary-action-btn w-full qr-scan-button"
              onClick={isScanning ? () => setIsScanning(false) : startScanning}
            >
              {isScanning ? (
                <>
                  <RefreshCw size={16} className="spin-icon" />
                  <span>Stop scanning</span>
                </>
              ) : (
                <>
                  <Camera size={16} />
                  <span>{scanError ? "Try camera again" : "Start camera"}</span>
                </>
              )}
            </button>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
