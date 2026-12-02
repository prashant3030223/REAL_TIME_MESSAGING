import { useEffect, useRef, useState } from "react";
import { apiFetch as fetch } from "../services/api.js";
import type { ClipboardEvent, FormEvent, KeyboardEvent } from "react";
import {
  Mail,
  Lock,
  KeyRound,
  ShieldCheck,
  User as UserIcon,
  AtSign,
  Eye,
  EyeOff,
  ArrowRight,
  ArrowLeft,
  CheckCircle2,
  Check,
  AlertCircle,
  Loader2,
  MessageCircle,
  Video,
  Compass,
  Upload,
} from "lucide-react";
import type { User } from "../services/types.js";
import { createCompressedProfileAvatar } from "../services/avatarImage.js";
import { soundFx } from "../services/soundFx.js";
import { MEMOJI_AVATARS, DEFAULT_AVATAR } from "../services/avatars.js";
import { getInviterUsername } from "../services/inviteLinks.js";
import { PasswordStrength } from "../components/PasswordStrength.js";
import { isPasswordStrong } from "../services/passwordPolicy.js";

type AuthProps = {
  isOpen: boolean;
  onSignedIn: (user: User, isNewUser?: boolean) => void;
};

type AuthMode = "login" | "signup" | "forgot";

function maskEmail(value: string): string {
  const [name = "", domain = ""] = value.split("@");
  if (!name || !domain) return value;
  return `${name.slice(0, 2)}${"•".repeat(Math.max(4, Math.min(name.length - 2, 8)))}@${domain}`;
}

export function WhatsAppAuth({ isOpen, onSignedIn }: AuthProps) {
  const [mode, setMode] = useState<AuthMode>("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [username, setUsername] = useState("");
  const [usernameCheckStatus, setUsernameCheckStatus] = useState<"idle" | "checking" | "available" | "unavailable">("idle");
  const [usernameCheckMessage, setUsernameCheckMessage] = useState("");
  const [signupConfirmPassword, setSignupConfirmPassword] = useState("");
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [selectedAvatar, setSelectedAvatar] = useState(DEFAULT_AVATAR);
  const avatarPhotoInputRef = useRef<HTMLInputElement | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [showSignupConfirmPassword, setShowSignupConfirmPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isProcessingAvatar, setIsProcessingAvatar] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");

  // Forgot Password flow state
  const [forgotStep, setForgotStep] = useState<1 | 2 | 3>(1);
  const [resetCode, setResetCode] = useState(["", "", "", "", "", ""]);
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [infoMessage, setInfoMessage] = useState("");
  const [resendCountdown, setResendCountdown] = useState(0);
  const resetCodeInputRefs = useRef<(HTMLInputElement | null)[]>([]);
  const inviterUsername = getInviterUsername(window.location.search);

  async function handleAvatarPhoto(file?: File) {
    if (!file) return;
    setIsProcessingAvatar(true);
    setErrorMessage("");
    try {
      const avatar = await createCompressedProfileAvatar(file);
      setSelectedAvatar(avatar);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "Could not process that photo.");
    } finally {
      setIsProcessingAvatar(false);
    }
  }

  useEffect(() => {
    if (isOpen && mode === "forgot" && forgotStep === 2) {
      resetCodeInputRefs.current[0]?.focus({ preventScroll: true });
    }
  }, [isOpen, mode, forgotStep]);

  useEffect(() => {
    if (resendCountdown <= 0) return;
    const timer = window.setTimeout(() => setResendCountdown((value) => value - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [resendCountdown]);

  useEffect(() => {
    if (mode !== "signup") {
      setUsernameCheckStatus("idle");
      setUsernameCheckMessage("");
      return;
    }

    const cleanUsername = username.trim().toLowerCase().replace(/^@/, "");
    if (!cleanUsername) {
      setUsernameCheckStatus("idle");
      setUsernameCheckMessage("");
      return;
    }
    if (cleanUsername.length < 3) {
      setUsernameCheckStatus("unavailable");
      setUsernameCheckMessage("Username must be at least 3 characters.");
      return;
    }

    const controller = new AbortController();
    setUsernameCheckStatus("checking");
    setUsernameCheckMessage("Checking username...");
    const timer = window.setTimeout(() => {
      fetch(`/api/auth/check-username?username=${encodeURIComponent(cleanUsername)}`, {
        signal: controller.signal,
      })
        .then(async (response) => {
          if (!response.ok) throw new Error("Could not check username availability.");
          return response.json();
        })
        .then((data: { available: boolean; error?: string; message?: string }) => {
          setUsernameCheckStatus(data.available ? "available" : "unavailable");
          setUsernameCheckMessage(data.available ? (data.message || "Username is available.") : (data.error || "Username is already taken."));
        })
        .catch((error: unknown) => {
          if (error instanceof DOMException && error.name === "AbortError") return;
          setUsernameCheckStatus("idle");
          setUsernameCheckMessage("Could not check username now. It will be checked when you create the account.");
        });
    }, 300);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [username, mode]);

  if (!isOpen) return null;

  function switchMode(newMode: AuthMode) {
    setMode(newMode);
    setErrorMessage("");
    setInfoMessage("");
    setForgotStep(1);
    setResetCode(["", "", "", "", "", ""]);
    setNewPassword("");
    setConfirmPassword("");
    setSignupConfirmPassword("");
    setAcceptedTerms(false);
    setShowSignupConfirmPassword(false);
    setResendCountdown(0);
  }

  function handleResetCodeChange(index: number, value: string) {
    const digits = value.replace(/\D/g, "");
    if (digits.length > 1) {
      const pastedDigits = digits.slice(0, 6).split("");
      const nextCode = ["", "", "", "", "", ""];
      pastedDigits.forEach((digit, digitIndex) => {
        nextCode[digitIndex] = digit;
      });
      setResetCode(nextCode);
      resetCodeInputRefs.current[Math.min(pastedDigits.length, 5)]?.focus();
      return;
    }

    const nextCode = [...resetCode];
    nextCode[index] = digits.slice(0, 1);
    setResetCode(nextCode);
    if (digits && index < 5) {
      resetCodeInputRefs.current[index + 1]?.focus();
    }
  }

  function handleResetCodePaste(event: ClipboardEvent<HTMLInputElement>) {
    const pastedDigits = event.clipboardData.getData("text").replace(/\D/g, "").slice(0, 6).split("");
    if (!pastedDigits.length) return;

    event.preventDefault();
    const nextCode = ["", "", "", "", "", ""];
    pastedDigits.forEach((digit, index) => {
      nextCode[index] = digit;
    });
    setResetCode(nextCode);
    resetCodeInputRefs.current[Math.min(pastedDigits.length, 5)]?.focus();
  }

  function handleResetCodeKeyDown(index: number, event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Backspace" && !resetCode[index] && index > 0) {
      resetCodeInputRefs.current[index - 1]?.focus();
    } else if (event.key === "ArrowLeft" && index > 0) {
      event.preventDefault();
      resetCodeInputRefs.current[index - 1]?.focus();
    } else if (event.key === "ArrowRight" && index < 5) {
      event.preventDefault();
      resetCodeInputRefs.current[index + 1]?.focus();
    }
  }

  async function handleResendResetCode() {
    setErrorMessage("");
    setIsSubmitting(true);
    try {
      const cleanEmail = email.trim();
      const response = await fetch("/api/auth/forgot-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: cleanEmail }),
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data?.error?.message || "Failed to resend reset code.");
      }

      setResetCode(["", "", "", "", "", ""]);
      setInfoMessage("A new verification code has been sent.");
      setResendCountdown(30);
      resetCodeInputRefs.current[0]?.focus({ preventScroll: true });
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to resend reset code.");
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setErrorMessage("");

    const cleanEmail = email.trim();
    if (!cleanEmail) {
      setErrorMessage("Please enter your email address.");
      return;
    }

    if (mode === "forgot") {
      if (forgotStep === 1) {
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
          setErrorMessage("Enter the email address linked to your account.");
          return;
        }
        setIsSubmitting(true);
        try {
          const response = await fetch("/api/auth/forgot-password", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email: cleanEmail }),
          });

          const data = await response.json();
          if (!response.ok) {
            throw new Error(data?.error?.message || "Failed to request password reset code.");
          }

          setResetCode(["", "", "", "", "", ""]);
          setInfoMessage("");
          setResendCountdown(30);
          setForgotStep(2);
        } catch (err) {
          setErrorMessage(err instanceof Error ? err.message : "Failed to request reset code.");
        } finally {
          setIsSubmitting(false);
        }
        return;
      }

      if (forgotStep === 2) {
        if (!/^\d{6}$/.test(resetCode.join(""))) {
          setErrorMessage("Please enter the complete 6-digit verification code.");
          return;
        }
        setIsSubmitting(true);
        try {
          const response = await fetch("/api/auth/verify-reset-code", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email: cleanEmail, code: resetCode.join("") }),
          });
          const data = await response.json();
          if (!response.ok) {
            throw new Error(data?.error?.message || "The verification code is invalid.");
          }
          setInfoMessage("");
          setForgotStep(3);
        } catch (err) {
          setErrorMessage(err instanceof Error ? err.message : "The verification code is invalid.");
        } finally {
          setIsSubmitting(false);
        }
        return;
      }

      const cleanCode = resetCode.join("");
      if (!isPasswordStrong(newPassword)) {
        setErrorMessage("Use at least 8 characters, a number, and a symbol.");
        return;
      }
      if (newPassword !== confirmPassword) {
        setErrorMessage("Your passwords do not match.");
        return;
      }
      setIsSubmitting(true);
      try {
        const response = await fetch("/api/auth/reset-password", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            email: cleanEmail,
            code: cleanCode,
            newPassword,
          }),
        });

        const data = await response.json();
        if (!response.ok) {
          throw new Error(data?.error?.message || "Failed to reset password. Please check your code.");
        }

        soundFx.playCallConnect();
        onSignedIn(data.user);
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : "Password reset failed.");
      } finally {
        setIsSubmitting(false);
      }
      return;
    }

    if (mode === "signup" && !isPasswordStrong(password)) {
      setErrorMessage("Use at least 8 characters, a number, and a symbol.");
      return;
    }
    if (mode === "signup" && password !== signupConfirmPassword) {
      setErrorMessage("Your passwords do not match.");
      return;
    }
    if (mode === "signup" && !acceptedTerms) {
      setErrorMessage("Please agree to the Terms and Privacy Policy to continue.");
      return;
    }
    if (mode === "signup" && isProcessingAvatar) {
      setErrorMessage("Please wait for your profile photo to finish processing.");
      return;
    }
    if (mode === "login" && password.length < 6) {
      setErrorMessage("Enter your password.");
      return;
    }

    const submitStartedAt = Date.now();
    setIsSubmitting(true);
    const waitForSignInTransition = async () => {
      const remaining = 500 - (Date.now() - submitStartedAt);
      if (remaining > 0) {
        await new Promise<void>((resolve) => {
          window.setTimeout(resolve, remaining);
        });
      }
    };

    try {
      if (mode === "login") {
        const response = await fetch("/api/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            email: cleanEmail,
            password,
          }),
        });

        const data = await response.json();
        if (!response.ok) {
          throw new Error(data?.error?.message || "Invalid email or password.");
        }

        await waitForSignInTransition();
        soundFx.playCallConnect();
        onSignedIn(data.user, false);
      } else {
        const cleanDisplayName = displayName.trim();
        const cleanUsername = username.trim().toLowerCase();

        const response = await fetch("/api/auth/register", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            email: cleanEmail,
            password,
            displayName: cleanDisplayName || undefined,
            username: cleanUsername || undefined,
            avatar: selectedAvatar,
          }),
        });

        const data = await response.json();
        if (!response.ok) {
          if (data?.error?.code === "USERNAME_TAKEN") {
            setUsernameCheckStatus("unavailable");
            setUsernameCheckMessage(data.error.message || "This username is already taken. Try another.");
            return;
          }
          throw new Error(data?.error?.message || "Failed to create account. Please try again.");
        }

        soundFx.playCallConnect();
        onSignedIn(data.user, true);
      }
    } catch (err) {
      if (mode === "login") await waitForSignInTransition();
      setErrorMessage(err instanceof Error ? err.message : "Authentication failed.");
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <div className={`auth-overlay whatsapp-auth-overlay auth-mode-${mode}`}>
      <div className="auth-page-layout">
        <aside className="auth-marketing">
          <div className="auth-marketing-brand">
            <img src="/logo.svg" alt="ConnectSphere" className="auth-marketing-logo" />
          </div>
          <div className="auth-marketing-copy">
            <h1>
              {mode === "signup"
                ? "Create your account and connect in real time"
                : "Connect, communicate and collaborate in real time"}
            </h1>
            <p>
              {mode === "signup"
                ? "Pick a 3D avatar, choose a name and start chatting in minutes."
                : "One place for your chats, calls and shared work."}
            </p>
            <ul className="auth-feature-list">
              <li>
                <span className="auth-feature-icon"><MessageCircle size={19} /></span>
                <span><strong>Chat</strong><small>Messages, media and voice notes</small></span>
              </li>
              <li>
                <span className="auth-feature-icon"><Video size={19} /></span>
                <span><strong>Voice and video calls</strong><small>Call from the same window</small></span>
              </li>
              <li>
                <span className="auth-feature-icon"><Compass size={19} /></span>
                <span><strong>Workspace</strong><small>Draw, write and plan together</small></span>
              </li>
            </ul>
          </div>
          <p className="auth-marketing-footer">Secure sign-in · Your conversations stay private</p>
        </aside>

        <div className="auth-card whatsapp-auth-card">
          <div className="auth-mobile-brand">
            <img src="/logo.svg" alt="ConnectSphere" className="auth-brand-horizontal-logo" />
          </div>
        {mode === "forgot" ? (
          <div className="auth-flow-heading">
            <button
              type="button"
              className="auth-flow-back"
              onClick={() => {
                setErrorMessage("");
                if (forgotStep > 1) setForgotStep((step) => (step - 1) as 1 | 2);
                else switchMode("login");
              }}
              aria-label={forgotStep > 1 ? "Go back one step" : "Back to sign in"}
            >
              <ArrowLeft size={22} />
            </button>
            <div className="auth-flow-icon">
              {forgotStep === 1 ? <KeyRound /> : forgotStep === 2 ? <Mail /> : <Lock />}
            </div>
            <h1>{forgotStep === 1 ? "Forgot password?" : forgotStep === 2 ? "Check your email" : "Set a new password"}</h1>
            <p>
              {forgotStep === 1
                ? "No worries. Enter your email and we’ll send you a 6-digit code to reset it."
                : forgotStep === 2
                ? <>We sent a 6-digit code to <strong>{maskEmail(email.trim())}</strong>. It expires in 15 minutes.</>
                : "Choose something you haven’t used before."}
            </p>
          </div>
        ) : (
          <>
            {mode === "login" && (
              <div className="auth-panel-heading">
                <h2>Welcome back</h2>
                <p>Sign in to continue</p>
              </div>
            )}

            <div className="auth-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={mode === "login"}
                className={`auth-tab-btn ${mode === "login" ? "is-active" : ""}`}
                onClick={() => switchMode("login")}
              >
                Sign in
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === "signup"}
                className={`auth-tab-btn ${mode === "signup" ? "is-active" : ""}`}
                onClick={() => switchMode("signup")}
              >
                Create account
              </button>
            </div>
          </>
        )}

        {mode === "signup" && inviterUsername && (
          <div className="auth-info-banner auth-invite-banner" role="status">
            <CheckCircle2 size={17} />
            <span>
              Invited by <strong>@{inviterUsername}</strong>
            </span>
          </div>
        )}

        {/* Info Banner */}
        {infoMessage && (
          <div className="auth-info-banner" role="status">
            <CheckCircle2 size={16} style={{ flexShrink: 0, marginTop: 1 }} />
            <span>{infoMessage}</span>
          </div>
        )}

        {/* Error Banner */}
        {errorMessage && (
          <div className="auth-error-banner" role="alert">
            <AlertCircle size={16} className="auth-error-icon" />
            <span>{errorMessage}</span>
          </div>
        )}

        {/* Authentication Form */}
        <form onSubmit={handleSubmit} className={`auth-form ${mode === "signup" ? "auth-signup-form" : ""}`} noValidate>
          {mode === "forgot" ? (
            <>
              {forgotStep === 1 ? (
                <>
                  <div className="auth-field">
                    <label className="auth-label" htmlFor="auth-forgot-email">
                      Email address
                    </label>
                    <div className="auth-input-wrapper">
                      <Mail size={16} className="auth-input-icon" />
                      <input
                        id="auth-forgot-email"
                        type="email"
                        className="auth-input"
                        placeholder="name@connectsphere.app"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        autoComplete="email"
                        autoFocus
                        required
                      />
                    </div>
                  </div>

                  <button
                    type="submit"
                    className="auth-submit-btn"
                    disabled={isSubmitting || !email.trim()}
                  >
                    {isSubmitting ? (
                      <>
                        <Loader2 size={16} className="auth-spinner" />
                        <span>Sending reset code...</span>
                      </>
                    ) : (
                      <span>Send reset code</span>
                    )}
                  </button>

                  <button
                    type="button"
                    className="auth-text-action"
                    onClick={() => switchMode("login")}
                  >
                    Back to sign in
                  </button>
                </>
              ) : forgotStep === 2 ? (
                <>
                  <div className="auth-field">
                    <label id="auth-reset-code-label" className="auth-label" htmlFor="auth-reset-code">
                      Verification code
                    </label>
                    <div className="auth-otp-boxes" role="group" aria-labelledby="auth-reset-code-label">
                      {Array.from({ length: 6 }, (_, index) => (
                        <input
                          key={index}
                          id={index === 0 ? "auth-reset-code" : undefined}
                          ref={(element) => { resetCodeInputRefs.current[index] = element; }}
                          type="text"
                          className={`auth-otp-box ${resetCode[index] ? "has-value" : ""}`}
                          inputMode="numeric"
                          pattern="[0-9]*"
                          autoComplete={index === 0 ? "one-time-code" : "off"}
                          aria-label={`Verification code digit ${index + 1} of 6`}
                          value={resetCode[index] ?? ""}
                          onChange={(event) => handleResetCodeChange(index, event.target.value)}
                          onPaste={handleResetCodePaste}
                          onKeyDown={(event) => handleResetCodeKeyDown(index, event)}
                          disabled={isSubmitting}
                        />
                      ))}
                    </div>
                  </div>

                  <button
                    type="submit"
                    className="auth-submit-btn"
                    disabled={isSubmitting || resetCode.join("").length < 6}
                  >
                    {isSubmitting ? (
                      <>
                        <Loader2 size={16} className="auth-spinner" />
                        <span>Verifying code...</span>
                      </>
                    ) : (
                      <span>Verify code</span>
                    )}
                  </button>

                  <p className="auth-resend-prompt">
                    Didn’t get it?{" "}
                    <button
                      type="button"
                      className="auth-inline-action"
                      onClick={handleResendResetCode}
                      disabled={isSubmitting || resendCountdown > 0}
                    >
                      {isSubmitting ? "Sending..." : resendCountdown > 0 ? `Resend in 0:${String(resendCountdown).padStart(2, "0")}` : "Resend code"}
                    </button>
                  </p>
                  <button type="button" className="auth-text-action" onClick={() => {
                    setForgotStep(1);
                    setResetCode(["", "", "", "", "", ""]);
                    setInfoMessage("");
                  }}>
                    Change email
                  </button>
                </>
              ) : (
                <>
                  <div className="auth-field">
                    <label className="auth-label" htmlFor="auth-new-password">New password</label>
                    <div className="auth-input-wrapper">
                      <Lock size={16} className="auth-input-icon" />
                      <input
                        id="auth-new-password"
                        type={showNewPassword ? "text" : "password"}
                        className="auth-input"
                        placeholder="Create a password"
                        value={newPassword}
                        onChange={(e) => setNewPassword(e.target.value)}
                        maxLength={128}
                        autoComplete="new-password"
                        aria-describedby="reset-password-strength"
                        required
                      />
                      <button
                        type="button"
                        className="auth-toggle-pwd-btn"
                        onClick={() => setShowNewPassword((prev) => !prev)}
                        title={showNewPassword ? "Hide password" : "Show password"}
                        aria-label={showNewPassword ? "Hide password" : "Show password"}
                      >
                        {showNewPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                      </button>
                    </div>
                    <PasswordStrength password={newPassword} id="reset-password-strength" />
                  </div>

                  <div className="auth-field">
                    <label className="auth-label" htmlFor="auth-confirm-password">Confirm password</label>
                    <div className={`auth-input-wrapper ${confirmPassword && confirmPassword !== newPassword ? "has-error" : ""}`}>
                      <Lock size={16} className="auth-input-icon" />
                      <input
                        id="auth-confirm-password"
                        type={showNewPassword ? "text" : "password"}
                        className="auth-input"
                        placeholder="Re-enter your password"
                        value={confirmPassword}
                        onChange={(e) => setConfirmPassword(e.target.value)}
                        autoComplete="new-password"
                        required
                      />
                    </div>
                    {confirmPassword && confirmPassword !== newPassword && (
                      <p className="auth-inline-error">Passwords don’t match yet.</p>
                    )}
                  </div>

                  <button
                    type="submit"
                    className="auth-submit-btn"
                    disabled={isSubmitting || !isPasswordStrong(newPassword) || newPassword !== confirmPassword}
                  >
                    {isSubmitting ? (
                      <>
                        <Loader2 size={16} className="auth-spinner" />
                        <span>Resetting password...</span>
                      </>
                    ) : (
                      <span>Reset password</span>
                    )}
                  </button>
                  <p className="auth-signout-note">You’ll be signed out of other devices.</p>
                </>
              )}
            </>
          ) : (
            <>
              {/* Sign Up Fields: Display Name & Username */}
              {mode === "signup" && (
                <>
                  <div className="auth-field">
                    <label className="auth-label" htmlFor="auth-display-name">
                      Full name
                    </label>
                    <div className="auth-input-wrapper">
                      <UserIcon size={16} className="auth-input-icon" />
                      <input
                        id="auth-display-name"
                        type="text"
                        className="auth-input"
                        placeholder="e.g. Prashant Yadav"
                        value={displayName}
                        onChange={(e) => setDisplayName(e.target.value)}
                        maxLength={80}
                      />
                    </div>
                  </div>

                  <div className="auth-field">
                    <label className="auth-label" htmlFor="auth-username">
                      Username <span className="auth-label-opt">(optional)</span>
                    </label>
                    <div className={`auth-input-wrapper ${usernameCheckStatus === "unavailable" ? "has-error" : ""}`}>
                      <AtSign size={16} className="auth-input-icon" />
                      <input
                        id="auth-username"
                        type="text"
                        className="auth-input"
                        placeholder="e.g. prashant"
                        value={username}
                        onChange={(e) => {
                          setUsername(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ""));
                          setUsernameCheckMessage("");
                          setUsernameCheckStatus("idle");
                        }}
                        maxLength={30}
                        aria-invalid={usernameCheckStatus === "unavailable"}
                        aria-describedby={usernameCheckMessage ? "auth-username-feedback" : undefined}
                      />
                    </div>
                    <div className="auth-username-feedback-slot" aria-live="polite">
                      <p
                        id="auth-username-feedback"
                        className={
                          usernameCheckStatus === "unavailable"
                            ? "auth-inline-error"
                            : usernameCheckStatus === "available"
                            ? "auth-inline-success"
                            : "auth-inline-hint"
                        }
                        role={usernameCheckStatus === "unavailable" ? "alert" : "status"}
                      >
                        {usernameCheckMessage}
                      </p>
                    </div>
                  </div>

                  {/* 3D Memoji Avatar Selector */}
                  <div className="auth-field">
                    <div className="auth-avatar-header-row">
                      <label className="auth-label">Choose avatar</label>
                      <label className="auth-upload-photo-link">
                        <Upload size={13} aria-hidden="true" />
                        Upload photo
                        <input
                          ref={avatarPhotoInputRef}
                          type="file"
                          accept="image/*"
                          onChange={(event) => {
                            handleAvatarPhoto(event.target.files?.[0]);
                            event.target.value = "";
                          }}
                        />
                      </label>
                    </div>

                    <div className="auth-avatar-picker">
                      <span className="auth-avatar-selected-badge">
                        <img src={selectedAvatar} alt="Selected avatar preview" className="mini-selected-avatar-preview" />
                        <span>Preview</span>
                      </span>
                      <div className="auth-memoji-grid">
                        <button
                          type="button"
                          className="auth-avatar-upload-tile"
                          title="Upload a custom photo"
                          aria-label="Upload a custom photo"
                          onClick={() => avatarPhotoInputRef.current?.click()}
                        >
                          <span className="upload-tile-plus">+</span>
                        </button>
                        {MEMOJI_AVATARS.map((m) => {
                          const isChosen = selectedAvatar === m.url;
                          return (
                            <button
                              key={m.id}
                              type="button"
                              className={`auth-memoji-tile ${isChosen ? "is-selected" : ""}`}
                              onClick={() => {
                                setSelectedAvatar(m.url);
                              }}
                              title={m.label}
                              aria-label={m.label}
                            >
                              <img src={m.url} alt={m.label} className="auth-memoji-img" />
                              {isChosen && (
                                <span className="memoji-check-badge">
                                  <Check size={11} strokeWidth={3} />
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                </>
              )}

              {/* Email Address */}
              <div className="auth-field">
                <label className="auth-label" htmlFor="auth-email">
                  {mode === "login" ? "Email or username" : "Email address"}
                </label>
                <div className="auth-input-wrapper">
                  <Mail size={16} className="auth-input-icon" />
                  <input
                    id="auth-email"
                    type={mode === "login" ? "text" : "email"}
                    className="auth-input"
                    placeholder="name@example.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    autoComplete="email"
                    required
                  />
                </div>
              </div>

              {/* Password */}
              <div className="auth-field">
                <div className="auth-field-header">
                  <label className="auth-label" htmlFor="auth-password">
                    Password
                  </label>
                  {mode === "signup" ? (
                    <span className="auth-field-hint">Create a strong password</span>
                  ) : (
                    <button
                      type="button"
                      className="auth-forgot-link"
                      onClick={() => switchMode("forgot")}
                    >
                      Forgot password?
                    </button>
                  )}
                </div>
                <div className="auth-input-wrapper">
                  <Lock size={16} className="auth-input-icon" />
                  <input
                    id="auth-password"
                    type={showPassword ? "text" : "password"}
                    className="auth-input"
                    placeholder={mode === "signup" ? "Create a password" : "Enter your password"}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    maxLength={128}
                    autoComplete={mode === "login" ? "current-password" : "new-password"}
                    required
                  />
                  <button
                    type="button"
                    className="auth-toggle-pwd-btn"
                    onClick={() => setShowPassword((prev) => !prev)}
                    title={showPassword ? "Hide password" : "Show password"}
                    aria-label={showPassword ? "Hide password" : "Show password"}
                  >
                    {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
                {mode === "signup" && <PasswordStrength password={password} id="signup-password-strength" />}
              </div>

              {mode === "signup" && (
                <>
                  <div className="auth-field">
                    <div className="auth-field-header">
                      <label className="auth-label" htmlFor="auth-signup-confirm-password">Confirm password</label>
                    </div>
                    <div className={`auth-input-wrapper ${signupConfirmPassword && signupConfirmPassword !== password ? "has-error" : ""}`}>
                      <Lock size={16} className="auth-input-icon" />
                      <input
                        id="auth-signup-confirm-password"
                        type={showSignupConfirmPassword ? "text" : "password"}
                        className="auth-input"
                        placeholder="Confirm password"
                        value={signupConfirmPassword}
                        onChange={(e) => {
                          setSignupConfirmPassword(e.target.value);
                          if (e.target.value === password) {
                            setErrorMessage((current) => current === "Your passwords do not match." ? "" : current);
                          }
                        }}
                        maxLength={128}
                        autoComplete="new-password"
                        required
                      />
                      <button
                        type="button"
                        className="auth-toggle-pwd-btn"
                        onClick={() => setShowSignupConfirmPassword((prev) => !prev)}
                        title={showSignupConfirmPassword ? "Hide password" : "Show password"}
                        aria-label={showSignupConfirmPassword ? "Hide password" : "Show password"}
                      >
                        {showSignupConfirmPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                      </button>
                    </div>
                    {signupConfirmPassword && signupConfirmPassword !== password && (
                      <p className="auth-inline-error">Passwords don’t match yet.</p>
                    )}
                  </div>

                  <label className="auth-terms-row">
                    <input
                      type="checkbox"
                      required
                      checked={acceptedTerms}
                      onChange={(e) => {
                        setAcceptedTerms(e.target.checked);
                        if (e.target.checked) {
                          setErrorMessage((current) => current === "Please agree to the Terms and Privacy Policy to continue." ? "" : current);
                        }
                      }}
                    />
                    <span>I agree to the <strong>Terms and Privacy Policy</strong></span>
                  </label>
                </>
              )}

              {/* Submit Action Button */}
              <button
                type="submit"
                className="auth-submit-btn"
                aria-busy={isSubmitting}
                disabled={
                  isSubmitting ||
                  (mode === "signup" && isProcessingAvatar) ||
                  !email.trim() ||
                  (mode === "login" && password.length < 6)
                }
              >
                {isSubmitting ? (
                  <>
                      <Loader2 size={16} className="auth-spinner" />
                    <span>{mode === "login" ? "Signing In..." : "Creating Account..."}</span>
                  </>
                ) : mode === "signup" && isProcessingAvatar ? (
                  <>
                    <Loader2 size={16} className="auth-spinner" />
                    <span>Preparing photo...</span>
                  </>
                ) : (
                  <>
                    <span>{mode === "login" ? "Sign in" : "Create account"}</span>
                    <ArrowRight size={16} />
                  </>
                )}
              </button>
            </>
          )}
        </form>

        {/* Switch Prompt */}
        {mode !== "forgot" && (
        <div className="auth-switch-prompt">
          {mode === "login" ? (
            <p>
              Don't have an account?{" "}
              <button
                type="button"
                className="auth-switch-link"
                onClick={() => switchMode("signup")}
              >
                Create one now
              </button>
            </p>
          ) : mode === "signup" ? (
            <p>
              Already have an account?{" "}
              <button
                type="button"
                className="auth-switch-link"
                onClick={() => switchMode("login")}
              >
                Sign in
              </button>
            </p>
          ) : null}
        </div>
        )}

        {mode !== "forgot" && (
          <div className="auth-security-tag">
            <ShieldCheck size={14} aria-hidden="true" />
            <span>Secure sign-in · Your conversations stay private</span>
          </div>
        )}
        </div>
      </div>
      {isSubmitting && mode === "login" && (
        <div className="auth-signin-transition" role="status" aria-live="polite">
          <div className="auth-signin-card">
            <div className="auth-signin-visual" aria-hidden="true">
              <span className="auth-signin-orbit auth-signin-orbit-outer" />
              <span className="auth-signin-orbit auth-signin-orbit-inner" />
              <div className="auth-signin-logo">
                <img src="/icon.svg" alt="" />
              </div>
            </div>
            <strong>Signing you in</strong>
            <p>Getting your conversations ready</p>
            <div className="auth-signin-progress" aria-hidden="true">
              <span />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// Export AuthView as alias for clarity
export const AuthView = WhatsAppAuth;
