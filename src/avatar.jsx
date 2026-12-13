import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { TalkingHead } from "@met4citizen/talkinghead";
import { LipsyncEn } from "@met4citizen/talkinghead/modules/lipsync-en.mjs";

/*
 * Talking 3D avatar for the "Talk with JR" chat — 100% free, runs in the visitor's browser.
 *  - Avatar: TalkingHead (MIT) + a CC0 MPFB character (public/avatar/jr-avatar.glb).
 *  - Voice, two levels:
 *      1. Device voice (default): the browser's own speechSynthesis — instant, nothing to download.
 *         The lips follow the text (TalkingHead muted lip-sync), one sentence at a time.
 *      2. HD voice (opt-in): HeadTTS (MIT) runs the Kokoro neural voice in the browser
 *         (WebGPU, WASM fallback) with phoneme timestamps -> exact lip-sync. The model is
 *         downloaded once (~90–160 MB) from Hugging Face and cached by the browser.
 *  - Listening: SpeechRecognition (Chrome / Edge / Safari) — see useMic in ai.jsx.
 * Nothing here talks to a paid service; the answers still come from /api/chat.
 */

const AVATAR_URL = "/avatar/jr-avatar.glb";
const HEADTTS_URL = "/avatar/headtts/modules/headtts.mjs";
const HD_VOICE = "af_heart";

export function hasWebGL() {
  try {
    const c = document.createElement("canvas");
    return !!(c.getContext("webgl2") || c.getContext("webgl"));
  } catch (_) {
    return false;
  }
}

// Speakable text: no markdown, no URLs, no emoji noise.
export function speakable(text) {
  return String(text || "")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/[*_#`>]+/g, "")
    .replace(/\(\s*\)/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function sentences(text) {
  const s = speakable(text);
  if (!s) return [];
  return (s.match(/[^.!?]+[.!?]+["')\]]?|[^.!?]+$/g) || [s]).map((x) => x.trim()).filter(Boolean);
}

function pickDeviceVoice() {
  if (typeof window === "undefined" || !window.speechSynthesis) return null;
  const all = window.speechSynthesis.getVoices() || [];
  const en = all.filter((v) => /^en[-_]US/i.test(v.lang));
  const pool = en.length ? en : all.filter((v) => /^en/i.test(v.lang));
  const prefer = [/samantha/i, /aria/i, /jenny/i, /google us english/i, /natural/i, /female/i, /zira/i];
  for (const re of prefer) {
    const v = pool.find((x) => re.test(x.name));
    if (v) return v;
  }
  return pool[0] || null;
}

const AvatarStage = forwardRef(function AvatarStage({ height = 210, onState }, ref) {
  const box = useRef(null);
  const head = useRef(null);
  const hd = useRef(null); // HeadTTS instance once ready
  const queue = useRef([]); // device-voice sentences waiting
  const speakingDevice = useRef(false);
  const [status, setStatus] = useState("loading"); // loading | ready | error
  const [progress, setProgress] = useState(0);
  const [hdState, setHdState] = useState("off"); // off | loading | on | error

  const report = (s) => { if (onState) onState(s); };

  useEffect(() => {
    let alive = true;
    let h;
    (async () => {
      try {
        h = new TalkingHead(box.current, {
          ttsEndpoint: "",
          lipsyncModules: [],
          lipsyncLang: "en",
          cameraView: "upper",
          cameraRotateEnable: false,
          cameraZoomEnable: false,
          cameraPanEnable: false,
          avatarMood: "happy",
          modelFPS: 30,
          modelPixelRatio: Math.min(window.devicePixelRatio || 1, 2),
        });
        h.lipsync.en = new LipsyncEn();
        await h.showAvatar(
          { url: AVATAR_URL, body: "F", avatarMood: "happy", lipsyncLang: "en" },
          (ev) => {
            if (alive && ev && ev.lengthComputable) setProgress(Math.round((ev.loaded / ev.total) * 100));
          }
        );
        if (!alive) { h.stop && h.stop(); return; }
        head.current = h;
        setStatus("ready");
        report("ready");
      } catch (e) {
        if (alive) { setStatus("error"); report("error"); }
      }
    })();
    const onVis = () => {
      if (!head.current) return;
      if (document.visibilityState === "visible") head.current.start(); else head.current.stop();
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      alive = false;
      document.removeEventListener("visibilitychange", onVis);
      try { window.speechSynthesis && window.speechSynthesis.cancel(); } catch (_) {}
      try { h && h.stop(); } catch (_) {}
      try { hd.current && hd.current.close && hd.current.close(); } catch (_) {}
    };
  }, []);

  // ---- Device voice: speak one sentence; the avatar lip-syncs the same text muted ----
  const nextDevice = () => {
    const s = queue.current.shift();
    if (!s) { speakingDevice.current = false; report("idle"); return; }
    speakingDevice.current = true;
    report("speaking");
    const u = new SpeechSynthesisUtterance(s);
    const v = pickDeviceVoice();
    if (v) u.voice = v;
    u.lang = (v && v.lang) || "en-US";
    u.rate = 1;
    u.onstart = () => {
      try { head.current && head.current.speakText(s, { avatarMute: true, lipsyncLang: "en" }); } catch (_) {}
    };
    const done = () => setTimeout(nextDevice, 120);
    u.onend = done;
    u.onerror = done;
    window.speechSynthesis.speak(u);
  };

  const sayDevice = (text) => {
    const parts = sentences(text);
    if (!parts.length) return;
    if (!window.speechSynthesis) {
      // No voice at all — lips only, so the avatar still "talks".
      try { head.current && head.current.speakText(parts.join(" "), { avatarMute: true }); } catch (_) {}
      return;
    }
    queue.current.push(...parts);
    if (!speakingDevice.current) nextDevice();
  };

  const stop = () => {
    queue.current = [];
    speakingDevice.current = false;
    try { window.speechSynthesis && window.speechSynthesis.cancel(); } catch (_) {}
    try { head.current && head.current.stopSpeaking(); } catch (_) {}
    report("idle");
  };

  const enableHd = async () => {
    if (hd.current || hdState === "loading") return;
    setHdState("loading");
    try {
      const mod = await import(/* @vite-ignore */ HEADTTS_URL);
      const t = new mod.HeadTTS({
        endpoints: ["webgpu", "wasm"],
        audioCtx: head.current ? head.current.audioCtx : undefined,
        languages: ["en-us"],
        voices: [HD_VOICE],
        dtypeWebgpu: "fp16",
        dtypeWasm: "q8",
        defaultVoice: HD_VOICE,
        trace: 0,
      });
      await t.connect();
      t.setup({ voice: HD_VOICE, language: "en-us", speed: 1, audioEncoding: "wav" });
      t.onmessage = (m) => {
        if (m.type === "audio" && head.current) {
          try { head.current.speakAudio(m.data, {}); } catch (_) {}
        }
      };
      t.onend = () => report("idle");
      hd.current = t;
      setHdState("on");
    } catch (e) {
      setHdState("error");
    }
  };

  useImperativeHandle(ref, () => ({
    say(text) {
      if (!head.current) return;
      if (hd.current && hdState === "on") {
        stop();
        report("speaking");
        try { hd.current.synthesize({ input: speakable(text) }); } catch (_) { sayDevice(text); }
        return;
      }
      sayDevice(text);
    },
    stop,
    listening(on) {
      try { head.current && (on ? head.current.lookAtCamera(4000) : head.current.lookAhead(800)); } catch (_) {}
    },
  }));

  return (
    <div style={{ position: "relative", height, borderRadius: 10, overflow: "hidden", background: "radial-gradient(ellipse at 50% 35%, #3a2f20 0%, #14110c 70%)", border: "1px solid #ffffff14", flexShrink: 0 }} data-avatar-stage={status}>
      <div ref={box} style={{ position: "absolute", inset: 0 }} />
      {status === "loading" && (
        <div style={stageNote}>Loading the assistant… {progress ? progress + "%" : ""}</div>
      )}
      {status === "error" && (
        <div style={stageNote}>The 3D assistant couldn't load on this device — the chat still works.</div>
      )}
      {status === "ready" && (
        <button
          type="button"
          onClick={enableHd}
          disabled={hdState === "loading" || hdState === "on"}
          title={hdState === "on" ? "HD voice is on" : "Natural voice — downloads about 100 MB once, then it's cached"}
          style={hdBtn(hdState)}
          data-hd-voice={hdState}
        >
          {hdState === "on" ? "✨ HD voice on" : hdState === "loading" ? "⏳ Loading HD voice…" : hdState === "error" ? "⚠ HD voice unavailable" : "✨ HD voice"}
        </button>
      )}
    </div>
  );
});

const stageNote = {
  position: "absolute", left: 10, right: 10, bottom: 10, textAlign: "center",
  color: "#e7dcc4", fontSize: 12, background: "#0008", borderRadius: 6, padding: "6px 8px",
};

const hdBtn = (s) => ({
  position: "absolute", right: 8, top: 8, background: s === "on" ? "#c9a25e" : "#0009",
  color: s === "on" ? "#0c0a08" : "#f2ece0", border: "1px solid #c9a25e66", borderRadius: 14,
  padding: "4px 10px", fontSize: 11, cursor: s === "off" || s === "error" ? "pointer" : "default",
});

export default AvatarStage;
