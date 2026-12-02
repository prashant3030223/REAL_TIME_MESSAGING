import { Capacitor } from "@capacitor/core";
import { Haptics, ImpactStyle } from "@capacitor/haptics";

let audioCtx: AudioContext | null = null;
let soundsEnabled = true;

function getAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  if (!audioCtx) {
    const AudioContextClass =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (AudioContextClass) audioCtx = new AudioContextClass();
  }
  return audioCtx;
}

function resumeAudioContext(context: AudioContext): void {
  if (context.state !== "suspended") return;
  void context.resume().catch(() => {});
}

function withAudioContext(fn: (ctx: AudioContext) => void): void {
  if (!soundsEnabled) return;
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    resumeAudioContext(ctx);
    fn(ctx);
  } catch {}
}

/**
 * Mobile Haptic Feedback helper
 */
export function triggerHaptic(pattern: number | number[] = 12): void {
  if (Capacitor.isNativePlatform()) {
    const intensity = Array.isArray(pattern) ? Math.max(...pattern) : pattern;
    const style = intensity >= 100
      ? ImpactStyle.Heavy
      : intensity >= 25
        ? ImpactStyle.Medium
        : ImpactStyle.Light;
    void Haptics.impact({ style }).catch((error: unknown) => {
      console.warn("Native haptic feedback is unavailable:", error);
    });
    return;
  }

  if (typeof window !== "undefined" && "navigator" in window && typeof navigator.vibrate === "function") {
    try {
      navigator.vibrate(pattern);
    } catch {}
  }
}

/**
 * Authentic WhatsApp Sounds Synthesized with Web Audio API
 */
export const soundFx = {
  setEnabled(enabled: boolean): void {
    soundsEnabled = enabled;
  },

  unlockAudio(): void {
    if (!soundsEnabled) return;
    try {
      const ctx = getAudioContext();
      if (ctx) resumeAudioContext(ctx);
    } catch {}
  },

  /**
   * WhatsApp Message Sent Sound:
   * The unmistakable crisp water-droplet / pop sound
   */
  playSent(): void {
    withAudioContext((ctx) => {
      const t = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = "sine";
      osc.frequency.setValueAtTime(450, t);
      osc.frequency.exponentialRampToValueAtTime(1250, t + 0.04);
      osc.frequency.exponentialRampToValueAtTime(900, t + 0.075);

      gain.gain.setValueAtTime(0.001, t);
      gain.gain.linearRampToValueAtTime(0.4, t + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.08);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.085);
    });
  },

  /**
   * WhatsApp Message Received Notification Sound:
   * The classic, iconic 2-tone chime ("Ding-Dong / Note")
   */
  playReceived(): void {
    withAudioContext((ctx) => {
      const t = ctx.currentTime;

      // Note 1: Bright bell (G5 ~784Hz)
      const osc1 = ctx.createOscillator();
      const gain1 = ctx.createGain();
      osc1.type = "sine";
      osc1.frequency.setValueAtTime(784, t);

      gain1.gain.setValueAtTime(0.001, t);
      gain1.gain.linearRampToValueAtTime(0.35, t + 0.015);
      gain1.gain.exponentialRampToValueAtTime(0.001, t + 0.14);

      osc1.connect(gain1);
      gain1.connect(ctx.destination);
      osc1.start(t);
      osc1.stop(t + 0.15);

      // Note 2: Higher chime (C6 ~1046.5Hz)
      const osc2 = ctx.createOscillator();
      const gain2 = ctx.createGain();
      osc2.type = "sine";
      osc2.frequency.setValueAtTime(1046.5, t + 0.095);

      gain2.gain.setValueAtTime(0.001, t + 0.095);
      gain2.gain.linearRampToValueAtTime(0.4, t + 0.115);
      gain2.gain.exponentialRampToValueAtTime(0.0001, t + 0.36);

      osc2.connect(gain2);
      gain2.connect(ctx.destination);
      osc2.start(t + 0.095);
      osc2.stop(t + 0.37);
    });
  },

  playChatNotification(): void {
    this.playReceived();
  },

  /**
   * WhatsApp Message Reaction Sound:
   * Soft, organic rounded pop blip
   */
  playReaction(): void {
    withAudioContext((ctx) => {
      const t = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = "sine";
      osc.frequency.setValueAtTime(520, t);
      osc.frequency.exponentialRampToValueAtTime(820, t + 0.04);

      gain.gain.setValueAtTime(0.001, t);
      gain.gain.linearRampToValueAtTime(0.28, t + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.06);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.065);
    });
  },

  /**
   * WhatsApp Outgoing Call Ringing Tone ("Tuuut... Tuuut..."):
   * Standard 440Hz + 480Hz dual-frequency ringing
   */
  startCallRinging(): () => void {
    if (typeof window === "undefined") return () => {};

    let activeInterval: number | null = null;
    const playRingBurst = () => {
      withAudioContext((ctx) => {
        const t = ctx.currentTime;
        const dur = 1.15;

        const osc1 = ctx.createOscillator();
        const osc2 = ctx.createOscillator();
        const gain = ctx.createGain();

        osc1.type = "sine";
        osc1.frequency.setValueAtTime(440, t);
        osc2.type = "sine";
        osc2.frequency.setValueAtTime(480, t);

        gain.gain.setValueAtTime(0.001, t);
        gain.gain.linearRampToValueAtTime(0.12, t + 0.04);
        gain.gain.setValueAtTime(0.12, t + dur - 0.04);
        gain.gain.linearRampToValueAtTime(0.0001, t + dur);

        osc1.connect(gain);
        osc2.connect(gain);
        gain.connect(ctx.destination);

        osc1.start(t);
        osc2.start(t);
        osc1.stop(t + dur);
        osc2.stop(t + dur);
      });
    };

    playRingBurst();
    activeInterval = window.setInterval(playRingBurst, 3200);

    return () => {
      if (activeInterval !== null) {
        window.clearInterval(activeInterval);
        activeInterval = null;
      }
    };
  },

  /**
   * WhatsApp Incoming Call Ringtone:
   * Repeating melodic bell pattern with harmonics
   */
  startIncomingCallRinging(): () => void {
    if (typeof window === "undefined") return () => {};

    let activeInterval: number | null = null;
    const playBurst = () => {
      withAudioContext((ctx) => {
        const t = ctx.currentTime;
        const notes = [
          { f: 523.25, o: 0, d: 0.12 },
          { f: 659.25, o: 0.14, d: 0.12 },
          { f: 783.99, o: 0.28, d: 0.16 },
          { f: 1046.5, o: 0.44, d: 0.28 },
          { f: 880, o: 0.8, d: 0.14 },
          { f: 659.25, o: 0.98, d: 0.24 },
        ];
        notes.forEach(({ f, o, d }) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = "sine";
          osc.frequency.setValueAtTime(f, t + o);
          gain.gain.setValueAtTime(0.001, t + o);
          gain.gain.linearRampToValueAtTime(0.18, t + o + 0.02);
          gain.gain.exponentialRampToValueAtTime(0.0001, t + o + d);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(t + o);
          osc.stop(t + o + d);
        });
      });
    };

    playBurst();
    activeInterval = window.setInterval(playBurst, 2400);

    return () => {
      if (activeInterval !== null) {
        window.clearInterval(activeInterval);
        activeInterval = null;
      }
    };
  },

  /**
   * WhatsApp Call Connected Chime:
   * Crisp double rising chime
   */
  playCallConnect(): void {
    withAudioContext((ctx) => {
      const t = ctx.currentTime;
      [
        { freq: 587.33, offset: 0, dur: 0.12 },
        { freq: 880, offset: 0.09, dur: 0.2 },
      ].forEach(({ freq, offset, dur }) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(freq, t + offset);
        gain.gain.setValueAtTime(0.001, t + offset);
        gain.gain.linearRampToValueAtTime(0.25, t + offset + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + offset + dur);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(t + offset);
        osc.stop(t + offset + dur);
      });
    });
  },

  /**
   * WhatsApp Call End / Disconnect Sound:
   * The iconic 3 descending beeps
   */
  playCallEnd(): void {
    withAudioContext((ctx) => {
      const t = ctx.currentTime;
      [
        { freq: 480, offset: 0, dur: 0.075 },
        { freq: 360, offset: 0.09, dur: 0.075 },
        { freq: 240, offset: 0.18, dur: 0.14 },
      ].forEach(({ freq, offset, dur }) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(freq, t + offset);
        gain.gain.setValueAtTime(0.001, t + offset);
        gain.gain.linearRampToValueAtTime(0.24, t + offset + 0.01);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + offset + dur);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(t + offset);
        osc.stop(t + offset + dur);
      });
    });
  },

  playCallDisconnect(): void {
    this.playCallEnd();
  },

  playVoiceTone(_frequency?: number): void {},

  /**
   * WhatsApp Dialpad / Keypad Touch Sound:
   * Subtle, clean wooden tap sound
   */
  playDtmf(_key: string): void {
    withAudioContext((ctx) => {
      const t = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = "sine";
      osc.frequency.setValueAtTime(1100, t);
      osc.frequency.exponentialRampToValueAtTime(450, t + 0.025);

      gain.gain.setValueAtTime(0.001, t);
      gain.gain.linearRampToValueAtTime(0.18, t + 0.004);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.028);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.03);
    });
  },
};
