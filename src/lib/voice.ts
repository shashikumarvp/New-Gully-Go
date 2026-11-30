/**
 * Voice guidance via Web Speech API + a silent looping <audio> keep-alive so
 * iOS Safari keeps the audio session alive (and speechSynthesis working) when
 * the screen is locked.
 *
 * Clarity strategy:
 *  1. Prefer iOS "Natural" / "Premium" / "Enhanced" voices — the old default
 *     voices sound muffled at navigation volume; Natural voices are far clearer.
 *  2. Prefer en-IN (Bengaluru drivers hear Indian English), then en-GB, en-US.
 *  3. Slightly slower rate (0.95) — intelligibility beats speed for turn calls.
 */

let keepAlive: HTMLAudioElement | null = null;
let keepAliveUrl: string | null = null;
let enabled = true;
let voice: SpeechSynthesisVoice | null = null;
const spoken: string[] = [];

/** Build a 2-second silent 8 kHz mono 16-bit PCM WAV in memory. */
function buildSilentWav(): string {
  const sampleRate = 8000;
  const seconds = 2;
  const numSamples = sampleRate * seconds;
  const buf = new ArrayBuffer(44 + numSamples * 2);
  const v = new DataView(buf);
  const str = (o: number, s: string) => {
    for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i));
  };
  str(0, "RIFF");
  v.setUint32(4, 36 + numSamples * 2, true);
  str(8, "WAVE");
  str(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, "data");
  v.setUint32(40, numSamples * 2, true);
  // Near-silent dither (±1 LSB) so iOS doesn't treat it as "no audio".
  for (let i = 0; i < numSamples; i++) v.setInt16(44 + i * 2, i % 2 ? 1 : -1, true);
  return URL.createObjectURL(new Blob([buf], { type: "audio/wav" }));
}

/**
 * Pick the clearest available voice, preferring a clean female English voice:
 *  1. Female voices (by well-known voice names) — turn calls read better.
 *  2. Indian English first (natural for Bengaluru), then other English.
 *  3. "Natural / Premium / Neural" voices — the crisp, non-robotic ones.
 */
function pickVoice() {
  const voices = speechSynthesis.getVoices();
  if (!voices.length) return;
  // Well-known female voices across iOS / Android / Chrome / Edge.
  const female =
    /female|woman|girl|lady|samantha|victoria|kate|katya|karen|moira|tessa|zira|jenny|aria|susan|sonia|hazel|fiona|catherine|emma|lucy|joana|sabina|neerja|kalpana|veena|priya|aditi|sunhi|yuna/i;
  const crisp = /natural|premium|enhanced|siri|neural|online/i;
  const scoreOf = (v: SpeechSynthesisVoice) => {
    let s = 0;
    if (/en-IN/i.test(v.lang)) s += 6; // Indian English for Bengaluru
    else if (/en-GB|en-IE|en-AU|en-ZA/i.test(v.lang)) s += 3;
    else if (/en-US/i.test(v.lang)) s += 2;
    if (female.test(v.name)) s += 14; // strongly prefer a clear female voice
    if (crisp.test(v.name)) s += 5; // prefer the crisp neural/natural voices
    return s;
  };
  // Two passes: pick the best FEMALE English voice first; only fall back to any
  // English voice if the device has no female one at all.
  const en = voices.filter((v) => /^en/i.test(v.lang));
  const femaleVoices = en.filter((v) => female.test(v.name));
  const pool = femaleVoices.length ? femaleVoices : en;
  let best: SpeechSynthesisVoice | null = null;
  let bestScore = -1;
  for (const v of pool) {
    const s = scoreOf(v);
    if (s > bestScore) {
      bestScore = s;
      best = v;
    }
  }
  voice = best || en[0] || voices[0];
}

/** Build an utterance; the voice assignment is guarded so a quirky speech API
 *  in any browser can never throw and take navigation down with it. */
function makeUtterance(text: string) {
  const u = new SpeechSynthesisUtterance(text);
  try {
    if (voice) u.voice = voice;
  } catch {
    /* some engines reject non-native voice refs — fall back to the default voice */
  }
  u.rate = 0.98; // slightly slow = clearly intelligible at riding volume
  u.pitch = 1.05; // a touch brighter reads better for a female voice on a phone
  u.volume = 1;
  return u;
}

// Lock-screen throttle fallback: some browsers pause speechSynthesis when the
// page is hidden. If a spoken instruction hasn't actually started shortly after
// we requested it (while locked), we re-fire it so turn calls are never dropped.
function watchUtterance(u: SpeechSynthesisUtterance, priority: boolean) {
  let started = false;
  u.onstart = () => {
    started = true;
  };
  u.onend = () => {
    started = true;
  };
  window.setTimeout(() => {
    if (!started && document.hidden && priority) {
      try {
        speechSynthesis.cancel();
        speechSynthesis.speak(u);
      } catch {
        /* ignore */
      }
    }
  }, 4000);
}

function installTestHook() {
  try {
    (window as unknown as Record<string, unknown>).__gullygo = {
      audio: () => keepAlive,
      voice: getVoiceInfo,
      spoken: lastSpoken,
    };
  } catch {
    /* non-browser context */
  }
}

/** Must be called from a user gesture (Start Navigation tap) to unlock audio on iOS. */
export function startVoiceSession() {
  if (!("speechSynthesis" in window)) return;
  pickVoice();
  speechSynthesis.onvoiceschanged = pickVoice;
  installTestHook();

  if (!keepAlive) {
    keepAliveUrl = buildSilentWav();
    keepAlive = new Audio(keepAliveUrl);
    keepAlive.loop = true;
    keepAlive.volume = 0.01;
    keepAlive.setAttribute("playsinline", "true");
    (keepAlive as HTMLAudioElement & { webkitPlaysInline?: boolean }).webkitPlaysInline = true;
    keepAlive.preload = "auto";
  }
  keepAlive.play().catch(() => {});

  // Prime speech synthesis inside the gesture so the first turn call is instant.
  const u = makeUtterance("Navigation started. Ride safe.");
  speechSynthesis.cancel();
  speechSynthesis.speak(u);
  remember("Navigation started. Ride safe.");

  // Media Session metadata so the lock screen shows the app and doesn't kill audio.
  if ("mediaSession" in navigator) {
    try {
      navigator.mediaSession.metadata = new MediaMetadata({ title: "GullyGo navigation", artist: "Voice guidance active" });
      navigator.mediaSession.setActionHandler("pause", () => keepAlive?.play().catch(() => {}));
    } catch {}
  }
  document.addEventListener("visibilitychange", onVisibility);
}

function onVisibility() {
  // Returning from lock/hidden: make sure the keep-alive is still running so
  // speech keeps flowing while the screen is off.
  if (keepAlive && keepAlive.paused) keepAlive.play().catch(() => {});
}

export function stopVoiceSession() {
  document.removeEventListener("visibilitychange", onVisibility);
  if ("speechSynthesis" in window) speechSynthesis.cancel();
  if (keepAlive) {
    keepAlive.pause();
    keepAlive.currentTime = 0;
  }
}

export function setVoiceEnabled(v: boolean) {
  enabled = v;
  if (!v && "speechSynthesis" in window) speechSynthesis.cancel();
}
export function isVoiceEnabled() {
  return enabled;
}

function remember(t: string) {
  spoken.push(t);
  if (spoken.length > 50) spoken.shift();
}

export function speak(text: string, priority = false) {
  if (!enabled || !("speechSynthesis" in window) || !text) return;
  if (keepAlive && keepAlive.paused) keepAlive.play().catch(() => {});
  if (priority) speechSynthesis.cancel();
  const u = makeUtterance(text);
  speechSynthesis.speak(u);
  watchUtterance(u, priority);
  remember(text);
}

/** Short sample so the rider can confirm the voice is audible and clear.
 *  Re-selects the voice first so the preview is the actual voice used for turns. */
export function speakTest() {
  installTestHook();
  pickVoice();
  speak("Voice test. Turn left in two hundred meters, then continue straight.", true);
}

export function getVoiceInfo(): string {
  return voice ? `${voice.name} (${voice.lang})` : "system default";
}

export function lastSpoken(): string[] {
  return [...spoken];
}
