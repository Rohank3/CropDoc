import { Language } from "@/types";
import { fetchTtsAudio } from "./api";

let activeAudio: HTMLAudioElement | null = null;
let activeAudioUrl: string | null = null;

export function stopSpeaking(): void {
  if (typeof window !== "undefined" && "speechSynthesis" in window) {
    try {
      window.speechSynthesis.cancel();
    } catch {}
  }
  if (activeAudio) {
    try {
      activeAudio.pause();
      activeAudio.src = "";
    } catch {}
    activeAudio = null;
  }
  if (activeAudioUrl) {
    URL.revokeObjectURL(activeAudioUrl);
    activeAudioUrl = null;
  }
}

function findNativeVoice(lang: Language): SpeechSynthesisVoice | null {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) {
    return null;
  }
  const voices = window.speechSynthesis.getVoices();
  if (!voices || voices.length === 0) return null;

  const prefix = lang === "hi" ? "hi" : "en";
  return (
    voices.find((v) => v.lang.toLowerCase() === (lang === "hi" ? "hi-in" : "en-in")) ||
    voices.find((v) => v.lang.toLowerCase().startsWith(prefix)) ||
    null
  );
}

async function playServerTts(
  text: string,
  lang: Language,
  callbacks: { onStart?: () => void; onEnd?: () => void; onError?: (msg: string) => void }
): Promise<void> {
  try {
    const blob = await fetchTtsAudio(text, lang);
    const url = URL.createObjectURL(blob);
    const audio = new Audio(url);
    activeAudio = audio;
    activeAudioUrl = url;

    audio.onended = () => {
      stopSpeaking();
      callbacks.onEnd?.();
    };
    audio.onerror = () => {
      stopSpeaking();
      callbacks.onError?.("Unable to play audio.");
    };

    callbacks.onStart?.();
    await audio.play();
  } catch (err: unknown) {
    stopSpeaking();
    const msg = err instanceof Error ? err.message : "Speech playback failed";
    callbacks.onError?.(msg);
  }
}

/**
 * Speaks text using a native browser voice when available (e.g. Android Chrome hi-IN),
 * automatically falling back to backend /api/tts MP3 audio on desktop browsers (e.g. Brave) lacking Hindi voices.
 */
export async function speakTextWithFallback(
  text: string,
  lang: Language,
  callbacks: { onStart?: () => void; onEnd?: () => void; onError?: (msg: string) => void } = {}
): Promise<void> {
  stopSpeaking();
  if (!text.trim()) return;

  const nativeVoice = findNativeVoice(lang);
  if (typeof window !== "undefined" && "speechSynthesis" in window && nativeVoice) {
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.voice = nativeVoice;
    utterance.lang = nativeVoice.lang || (lang === "hi" ? "hi-IN" : "en-US");
    utterance.rate = 0.95;

    let fallbackTriggered = false;
    utterance.onend = () => {
      if (!fallbackTriggered) callbacks.onEnd?.();
    };
    utterance.onerror = () => {
      fallbackTriggered = true;
      void playServerTts(text, lang, callbacks);
    };

    callbacks.onStart?.();
    window.speechSynthesis.speak(utterance);
    return;
  }

  // Fallback directly to /api/tts MP3 (solves missing hi-IN voice in desktop Brave/Windows)
  await playServerTts(text, lang, callbacks);
}
