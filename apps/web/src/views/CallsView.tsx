import { useEffect, useState, type FormEvent } from "react";
import {
  Phone,
  Video,
  PhoneIncoming,
  PhoneOutgoing,
  PhoneMissed,
  PhoneOff,
  Trash2,
  Search,
  Zap,
  X,
  Sparkles,
  Clock3,
  Delete,
  Plus,
} from "lucide-react";
import type { CallRecord } from "../services/types.js";
import { getSafeAvatar } from "../services/avatars.js";
import { formatCallTimestamp } from "../services/time.js";

type CallsViewProps = {
  currentUserId: string;
  callHistory: CallRecord[];
  onStartCall: (
    peerName: string,
    peerAvatar: string,
    isVideo: boolean,
    targetUserId?: string,
    targetPhone?: string
  ) => void;
  onDeleteCallRecord: (recordId: string) => void;
  onClearCallHistory: () => void;
};

type CallReminder = {
  id: string;
  name: string;
  phone: string;
  at: string;
};

function readCallReminders(storageKey: string): { reminders: CallReminder[]; error: string | null } {
  try {
    const stored = window.localStorage.getItem(storageKey);
    if (!stored) return { reminders: [], error: null };
    const parsed: unknown = JSON.parse(stored);
    if (!Array.isArray(parsed)) {
      return { reminders: [], error: "Saved call reminders could not be read." };
    }
    const reminders = parsed.filter((item): item is CallReminder =>
      typeof item === "object" &&
      item !== null &&
      "id" in item && typeof item.id === "string" &&
      "name" in item && typeof item.name === "string" &&
      "phone" in item && typeof item.phone === "string" &&
      "at" in item && typeof item.at === "string" &&
      !Number.isNaN(Date.parse(item.at))
    );
    return {
      reminders,
      error: reminders.length === parsed.length ? null : "Some saved call reminders were invalid and were skipped.",
    };
  } catch {
    return { reminders: [], error: "Call reminders could not be loaded from this browser." };
  }
}

function toLocalDateTimeInput(date: Date): string {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export function CallsView({
  currentUserId,
  callHistory,
  onStartCall,
  onDeleteCallRecord,
  onClearCallHistory,
}: CallsViewProps) {
  const [filter, setFilter] = useState<"all" | "missed">("all");
  const [searchCall, setSearchCall] = useState("");
  const [storedReminders] = useState(() => readCallReminders(`connectsphere_call_reminders_v1_${encodeURIComponent(currentUserId)}`));
  const [reminders, setReminders] = useState(storedReminders.reminders);
  const [reminderError, setReminderError] = useState<string | null>(storedReminders.error);
  const [showReminderForm, setShowReminderForm] = useState(false);
  const [reminderName, setReminderName] = useState("");
  const [reminderPhone, setReminderPhone] = useState("");
  const [reminderAt, setReminderAt] = useState(() => toLocalDateTimeInput(new Date(Date.now() + 60 * 60 * 1000)));
  const [dialpadValue, setDialpadValue] = useState("");

  useEffect(() => {
    try {
      window.localStorage.setItem(`connectsphere_call_reminders_v1_${encodeURIComponent(currentUserId)}`, JSON.stringify(reminders));
      setReminderError(null);
    } catch {
      setReminderError("Call reminders could not be saved in this browser.");
    }
  }, [currentUserId, reminders]);

  function addReminder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const phone = reminderPhone.replace(/[^\d+*#]/g, "");
    const reminderDate = new Date(reminderAt);
    if (!phone) {
      setReminderError("Enter a phone number for the reminder.");
      return;
    }
    if (Number.isNaN(reminderDate.getTime()) || reminderDate.getTime() <= Date.now()) {
      setReminderError("Choose a reminder time in the future.");
      return;
    }
    setReminders((current) => [
      ...current,
      {
        id: crypto.randomUUID(),
        name: reminderName.trim() || phone,
        phone,
        at: reminderDate.toISOString(),
      },
    ].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)));
    setReminderName("");
    setReminderPhone("");
    setReminderAt(toLocalDateTimeInput(new Date(Date.now() + 60 * 60 * 1000)));
    setReminderError(null);
    setShowReminderForm(false);
  }

  function updateDialpad(value: string) {
    setDialpadValue((current) => `${current}${value}`.slice(0, 24));
  }

  const filteredHistory = callHistory.filter((c) => {
    if (filter === "missed" && c.direction !== "missed") return false;
    if (searchCall.trim() && !c.peerName.toLowerCase().includes(searchCall.toLowerCase())) return false;
    return true;
  });

  const totalDurationSec = callHistory.reduce((acc, c) => acc + c.durationSec, 0);
  const totalMinutes = Math.round(totalDurationSec / 60);

  const formatDuration = (seconds: number) => {
    if (seconds === 0) return "Not connected";
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins}m ${secs < 10 ? "0" : ""}${secs}s`;
  };

  return (
    <div className="calls-page-layout">
      {/* Top Call Stats & Engine KPI Bar */}
      <div className="calls-kpi-bar" role="region" aria-label="Call statistics">
        <div className="kpi-card">
          <span className="kpi-label">Total Calls</span>
          <span className="kpi-value">{callHistory.length}</span>
        </div>
        <div className="kpi-card">
          <span className="kpi-label">Talk Time</span>
          <span className="kpi-value">{totalMinutes}m</span>
        </div>
        <div className="kpi-card">
          <span className="kpi-label">Missed Calls</span>
          <span className={`kpi-value ${callHistory.some((c) => c.direction === "missed") ? "text-danger" : ""}`}>
            {callHistory.filter((c) => c.direction === "missed").length}
          </span>
        </div>
        <div className="kpi-card is-engine">
          <span className="kpi-label">Call Recovery Mesh</span>
          <span className="kpi-value text-accent">Active · WebRTC HD</span>
        </div>
      </div>

      <div className="calls-dashboard-columns">
        {/* Call History */}
        <div className="calls-history-pane">
          <div className="calls-pane-header">
            <div>
              <h2>Call History</h2>
              <p className="subtitle-text">Voice, video &amp; conference logs</p>
            </div>

            <div className="calls-history-controls">
              <div className="calls-filter-tabs" role="group" aria-label="Filter call history">
                <button
                  type="button"
                  className={`filter-pill ${filter === "all" ? "is-active" : ""}`}
                  aria-pressed={filter === "all"}
                  onClick={() => setFilter("all")}
                >
                  All ({callHistory.length})
                </button>
                <button
                  type="button"
                  className={`filter-pill ${filter === "missed" ? "is-active" : ""}`}
                  aria-pressed={filter === "missed"}
                  onClick={() => setFilter("missed")}
                >
                  Missed ({callHistory.filter((c) => c.direction === "missed").length})
                </button>
              </div>
              {callHistory.length > 0 && (
                <button
                  type="button"
                  className="clear-call-history-btn"
                  onClick={() => {
                    if (window.confirm("Delete all call history from this device?")) onClearCallHistory();
                  }}
                >
                  <Trash2 size={13} /> Clear
                </button>
              )}
            </div>
          </div>

          {/* Call History Search */}
          {callHistory.length > 0 && (
            <div className="call-history-search-row">
              <div className="search-input-wrap">
                <Search size={14} className="search-icon" />
                <input
                  type="text"
                  placeholder="Filter call history by name..."
                  aria-label="Filter call history by name"
                  value={searchCall}
                  onChange={(e) => setSearchCall(e.target.value)}
                  className="call-search-input"
                />
                {searchCall && (
                  <button
                    type="button"
                    className="clear-search-btn"
                    onClick={() => setSearchCall("")}
                    aria-label="Clear call history search"
                    title="Clear search"
                  >
                    <X size={12} />
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Call Log Records */}
          <div className="call-records-list">
            {filteredHistory.length === 0 ? (
              <div className="empty-call-history-state">
                <div className="empty-conv-icon-circle">
                  <Phone size={28} />
                </div>
                <h3>{filter === "missed" ? "No missed calls" : "No call history yet"}</h3>
                <p>
                  {filter === "missed"
                    ? "Missed calls will appear here so you can easily call back."
                    : "Start a voice or video call from your chats or contacts."}
                </p>
              </div>
            ) : (
              filteredHistory.map((call) => {
                const safeAvatar = getSafeAvatar(call.peerAvatar, call.peerName);
                return (
                  <div key={call.id} className="call-record-card">
                    <div className="call-avatar-wrap">
                      <img src={safeAvatar} alt={call.peerName} className="call-avatar-img" />
                      <span className="call-direction-badge">
                        {call.direction === "incoming" && <PhoneIncoming size={12} className="text-success" />}
                        {call.direction === "outgoing" && <PhoneOutgoing size={12} className="text-accent" />}
                        {call.direction === "missed" && <PhoneMissed size={12} className="text-danger" />}
                        {call.direction === "declined" && <PhoneOff size={12} className="text-muted" />}
                      </span>
                    </div>

                    <div className="call-info">
                      <h4 className="call-peer-name">{call.peerName}</h4>
                      <div className="call-meta-row">
                        <span className="call-type-tag">
                          {call.type === "video" ? <Video size={12} /> : <Phone size={12} />}
                          {call.type === "video" ? "Video" : "Voice"}
                        </span>
                        <span className="meta-sep">·</span>
                        <span className="call-timestamp">{formatCallTimestamp(call.timestamp)}</span>
                        <span className="meta-sep">·</span>
                        <span className="call-duration-text">{formatDuration(call.durationSec)}</span>
                      </div>
                    </div>

                    <div className="call-quick-actions">
                      <button
                        type="button"
                        className="call-btn-circle"
                        onClick={() => onStartCall(call.peerName, safeAvatar, false, call.peerId)}
                        title="Call Back (Voice)"
                        aria-label={`Call ${call.peerName} by voice`}
                      >
                        <Phone size={15} />
                      </button>
                      <button
                        type="button"
                        className="call-btn-circle is-video"
                        onClick={() => onStartCall(call.peerName, safeAvatar, true, call.peerId)}
                        title="Call Back (Video)"
                        aria-label={`Call ${call.peerName} by video`}
                      >
                        <Video size={15} />
                      </button>
                      <button
                        type="button"
                        className="call-btn-circle call-delete-btn"
                        onClick={() => onDeleteCallRecord(call.id)}
                        aria-label={`Delete call with ${call.peerName}`}
                        title="Delete call record"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        <aside className="calls-tools-pane">
          <section className="calls-dialpad-pane">
            <div className="calls-tool-heading">
              <div>
                <h3>Dialpad</h3>
                <p className="dialpad-sub">Call any number</p>
              </div>
              <Phone size={18} />
            </div>
            <label className="dialpad-number-label" htmlFor="calls-dialpad-number">Phone number</label>
            <div className="dialpad-number-display">
              <input
                id="calls-dialpad-number"
                value={dialpadValue}
                onChange={(event) => setDialpadValue(event.target.value.replace(/[^\d+*#]/g, "").slice(0, 24))}
                placeholder="Enter a number"
                inputMode="tel"
                aria-label="Phone number to dial"
              />
              <button type="button" onClick={() => setDialpadValue((value) => value.slice(0, -1))} aria-label="Delete last digit" disabled={!dialpadValue}>
                <Delete size={17} />
              </button>
            </div>
            <div className="dialpad-key-grid">
              {["1", "2", "3", "4", "5", "6", "7", "8", "9", "*", "0", "#"].map((key) => (
                <button key={key} type="button" onClick={() => updateDialpad(key)} aria-label={`Dial ${key}`}>{key}</button>
              ))}
            </div>
            <button
              type="button"
              className="dialpad-call-btn"
              onClick={() => onStartCall(dialpadValue, getSafeAvatar("", dialpadValue), false, undefined, dialpadValue)}
              disabled={!dialpadValue.trim()}
            >
              <Phone size={17} /> Call
            </button>
          </section>

          <section className="call-reminders-pane">
            <div className="calls-tool-heading">
              <div>
                <h3>Reminders</h3>
                <p className="dialpad-sub">Your upcoming calls</p>
              </div>
              <button
                type="button"
                className="add-call-reminder-btn"
                onClick={() => setShowReminderForm((open) => !open)}
                aria-expanded={showReminderForm}
              >
                {showReminderForm ? <X size={16} /> : <Plus size={16} />}
                <span>{showReminderForm ? "Cancel" : "Add reminder"}</span>
              </button>
            </div>
            {reminderError && <p className="call-reminder-error" role="alert">{reminderError}</p>}
            {showReminderForm && (
              <form className="call-reminder-form" onSubmit={addReminder}>
                <label>
                  Name <span>(optional)</span>
                  <input value={reminderName} onChange={(event) => setReminderName(event.target.value)} maxLength={80} />
                </label>
                <label>
                  Phone number
                  <input value={reminderPhone} onChange={(event) => setReminderPhone(event.target.value)} inputMode="tel" required />
                </label>
                <label>
                  Date and time
                  <input type="datetime-local" value={reminderAt} onChange={(event) => setReminderAt(event.target.value)} required />
                </label>
                <button type="submit" className="dialpad-call-btn"><Clock3 size={16} /> Save reminder</button>
              </form>
            )}
            {reminders.length === 0 ? (
              <p className="empty-reminders-text">No reminders yet. Add one to remember a call.</p>
            ) : (
              <div className="call-reminders-list">
                {reminders.map((reminder) => (
                  <div className="call-reminder-row" key={reminder.id}>
                    <span className="call-reminder-icon"><Clock3 size={15} /></span>
                    <div className="call-reminder-details">
                      <strong>{reminder.name}</strong>
                      <span>{new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(reminder.at))}</span>
                    </div>
                    <button
                      type="button"
                      className="call-reminder-call-btn"
                      onClick={() => onStartCall(reminder.name, getSafeAvatar("", reminder.name), false, undefined, reminder.phone)}
                      aria-label={`Call ${reminder.name}`}
                    >
                      <Phone size={15} />
                    </button>
                    <button
                      type="button"
                      className="call-reminder-delete-btn"
                      onClick={() => setReminders((current) => current.filter((item) => item.id !== reminder.id))}
                      aria-label={`Delete reminder for ${reminder.name}`}
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>
        </aside>
      </div>
    </div>
  );
}
