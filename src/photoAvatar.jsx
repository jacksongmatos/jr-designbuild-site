import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { LipsyncEn } from "@met4citizen/talkinghead/modules/lipsync-en.mjs";
import { sentences, speakable } from "./speech.js";

/*
 * Jackson's 2D talking photo for the "Talk with JR" chat — 100% free, runs in the visitor's browser.
 *  - Face: one base frame of Jackson + small mouth / eye patches cut (offline, once) from a video
 *    generated from his photo (scripts/avatar-video in jr-erp-portal). The browser swaps the mouth
 *    patch to follow the speech, blinks and moves the head slightly — any answer, live.
 *  - Mouth timing, three sources:
 *      1. Device voice: speechSynthesis word-boundary events -> English letter-to-viseme rules.
 *      2. HD voice (HeadTTS / Kokoro, opt-in): exact viseme timestamps from the model.
 *      3. Jackson's own recorded voice (welcome + FAQ clips): the audio loudness.
 *  - Nothing here calls a paid service.
 */

const BASE = "/avatar/jackson/";
const HEADTTS_URL = "/avatar/headtts/modules/headtts.mjs";
const HD_VOICE = "am_michael";

// Oculus viseme -> one of Jackson's mouth shapes
const VISEME_SHAPE = {
  sil: "closed", PP: "closed", FF: "slight", TH: "slight", DD: "mid", kk: "mid", CH: "mid",
  SS: "slight", nn: "slight", RR: "mid", aa: "open", E: "wide", I: "wide", O: "round", U: "round",
};

const lipsync = new LipsyncEn();

// Visemes of one word, spread over `dur` seconds starting at `t0` (performance.now() seconds).
export function wordSchedule(word, t0, dur) {
  const w = lipsync.preProcessText(String(word || "")).trim();
  if (!w) return [];
  const v = lipsync.wordsToVisemes(w);
  if (!v || !v.visemes || !v.visemes.length) return [];
  const total = v.times[v.times.length - 1] + v.durations[v.durations.length - 1] || 1;
  return v.visemes.map((vis, i) => ({
    t: t0 + (v.times[i] / total) * dur,
    end: t0 + ((v.times[i] + v.durations[i]) / total) * dur,
    shape: VISEME_SHAPE[vis] || "mid",
  }));
}

// Loudness (0..1) -> mouth shape; `flip` alternates wide / round so it doesn't look mechanical.
export function levelShape(level, flip) {
  if (level < 0.02) return "closed";
  if (level < 0.05) return "slight";
  if (level < 0.1) return "mid";
  if (level < 0.18) return flip ? "round" : "wide";
  return "open";
}

function pickDeviceVoice() {
  if (typeof window === "undefined" || !window.speechSynthesis) return null;
  const all = window.speechSynthesis.getVoices() || [];
  const en = all.filter((v) => /^en[-_]US/i.test(v.lang));
  const pool = en.length ? en : all.filter((v) => /^en/i.test(v.lang));
  const prefer = [/guy/i, /davis/i, /andrew/i, /aaron/i, /google us english/i, /alex/i, /male/i, /natural/i, /david/i];
  for (const re of prefer) {
    const v = pool.find((x) => re.test(x.name));
    if (v) return v;
  }
  return pool[0] || null;
}

const EDGE_FADE = "linear-gradient(to right, transparent 0, #000 14%, #000 86%, transparent 100%)";
const pct = (v, of) => `${(v / of) * 100}%`;

const PhotoAvatar = forwardRef(function PhotoAvatar({ height = 210, onState }, ref) {
  const [man, setMan] = useState(null);
  const [status, setStatus] = useState("loading"); // loading | ready | error
  const [hdState, setHdState] = useState("off");
  const mouthImg = useRef(null);
  const eyesImg = useRef(null);
  const headBox = useRef(null);
  const bodyBox = useRef(null);
  const sched = useRef([]); // [{t,end,shape}] in seconds (performance.now()/1000)
  const queue = useRef([]);
  const speaking = useRef(false);
  const lastBoundary = useRef(0);
  const audio = useRef(null); // { ctx, analyser, src, buf }
  const hd = useRef(null);
  const listen = useRef(false);
  const ready = useRef(false); // state lags one render; say() can be called from onState("ready")

  const report = (s) => { if (onState) onState(s); };

  // ---- load the face ----
  useEffect(() => {
    let alive = true;
    fetch(BASE + "manifest.json")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error("no manifest"))))
      .then(async (m) => {
        const urls = [m.head || m.base, m.body, m.eyes && m.eyes.blink, ...Object.values((m.mouth && m.mouth.frames) || {})].filter(Boolean);
        await Promise.all(urls.map((u) => new Promise((ok, ko) => {
          const i = new Image(); i.onload = ok; i.onerror = ko; i.src = BASE + u;
        })));
        if (!alive) return;
        ready.current = true;
        setMan(m); setStatus("ready"); report("ready");
      })
      .catch(() => { if (alive) { setStatus("error"); report("error"); } });
    return () => {
      alive = false;
      try { window.speechSynthesis && window.speechSynthesis.cancel(); } catch (_) {}
      try { audio.current && audio.current.src && audio.current.src.stop(); } catch (_) {}
      try { hd.current && hd.current.close && hd.current.close(); } catch (_) {}
    };
  }, []);

  // ---- animation loop: mouth, blink, head ----
  useEffect(() => {
    if (!man) return;
    let raf;
    let shape = "base";
    let nextBlink = performance.now() + 2500;
    let blinkUntil = 0;
    let flipAt = 0;
    let flip = false;
    let talkLevel = 0, look = 0, lookTo = 0, tilt = 0;
    let nextLook = performance.now() + 2000;
    const data = new Uint8Array(512);
    const set = (s) => {
      if (s === shape || !mouthImg.current || !man.mouth) return;
      shape = s;
      if (s !== "base") mouthImg.current.src = BASE + man.mouth.frames[s];
      mouthImg.current.style.visibility = s === "base" ? "hidden" : "visible";
    };
    const tick = (now) => {
      const t = now / 1000;
      let target = "base";
      const a = audio.current;
      if (a && a.analyser && a.playing) {
        a.analyser.getByteTimeDomainData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i++) { const d = (data[i] - 128) / 128; sum += d * d; }
        if (now > flipAt) { flip = !flip; flipAt = now + 160 + Math.random() * 160; }
        target = levelShape(Math.sqrt(sum / data.length), flip);
      } else {
        sched.current = sched.current.filter((x) => x.end > t - 0.05);
        const cur = sched.current.find((x) => x.t <= t && x.end > t);
        if (cur) target = cur.shape;
        else if (speaking.current && now - lastBoundary.current > 900) {
          // voice without word events (some phones): plain open/close while it speaks
          target = Math.floor(now / 140) % 3 === 0 ? "closed" : Math.floor(now / 140) % 3 === 1 ? "mid" : "open";
        }
      }
      if (target === "closed" || target === "base") target = "base"; // base frame = mouth closed
      set(target);
      // blink
      if (now > nextBlink) { blinkUntil = now + 130; nextBlink = now + 2600 + Math.random() * 3200; }
      if (eyesImg.current) eyesImg.current.style.visibility = now < blinkUntil ? "visible" : "hidden";
      // head + body: breathing, sway, a look to the side now and then, nods while talking,
      // a tilt while listening. The head turns around the base of the neck, over the body.
      const talk = target !== "base" ? 1 : 0;
      talkLevel += ((talk ? 1 : 0) - talkLevel) * 0.08;
      if (now > nextLook) {
        lookTo = (Math.random() - 0.5) * (speaking.current ? 2.2 : 4);
        nextLook = now + 3500 + Math.random() * 4000;
      }
      look += (lookTo - look) * 0.03;
      const lt = listen.current ? 1 : 0;
      tilt += (lt * 3.2 - tilt) * 0.05;
      if (headBox.current) {
        const r = Math.sin(t * 0.55) * 1.1 + look + tilt + talkLevel * (Math.sin(t * 2.7) * 1.4 + Math.sin(t * 4.3) * 0.6);
        const x = look * 1.6 + Math.sin(t * 0.37) * 1.2;
        const y = Math.sin(t * 1.25) * 1.0 + talkLevel * Math.abs(Math.sin(t * 3.4)) * 2.2 - lt * 1.5;
        headBox.current.style.transform = `translate(${x.toFixed(2)}px, ${y.toFixed(2)}px) rotate(${r.toFixed(2)}deg)`;
      }
      if (bodyBox.current) {
        const br = Math.sin(t * 0.55 - 0.6) * 0.35 + look * 0.15 + tilt * 0.12;
        const by = Math.sin(t * 1.25) * 0.9 - lt * 0.8;
        const bs = 1 + Math.sin(t * 1.25) * 0.006;
        bodyBox.current.style.transform = `translateY(${by.toFixed(2)}px) rotate(${br.toFixed(2)}deg) scale(${bs.toFixed(4)})`;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [man]);

  // ---- device voice ----
  const nextDevice = () => {
    const s = queue.current.shift();
    if (!s) { speaking.current = false; report("idle"); return; }
    speaking.current = true;
    report("speaking");
    const u = new SpeechSynthesisUtterance(s);
    const v = pickDeviceVoice();
    if (v) u.voice = v;
    u.lang = (v && v.lang) || "en-US";
    u.rate = 1;
    u.onstart = () => { lastBoundary.current = performance.now(); };
    u.onboundary = (e) => {
      if (e.name && e.name !== "word") return;
      lastBoundary.current = performance.now();
      const rest = s.slice(e.charIndex);
      const word = (rest.match(/^[\w'’-]+/) || [""])[0] || rest.slice(0, e.charLength || 0);
      const dur = Math.max(0.16, Math.min(0.7, word.length * 0.068)) / (u.rate || 1);
      sched.current.push(...wordSchedule(word, performance.now() / 1000, dur));
    };
    const done = () => { sched.current = []; setTimeout(nextDevice, 120); };
    u.onend = done;
    u.onerror = done;
    window.speechSynthesis.speak(u);
  };

  const sayDevice = (text) => {
    const parts = sentences(text);
    if (!parts.length) return;
    if (!window.speechSynthesis) {
      // no voice on this device: the lips still move with the text
      let t0 = performance.now() / 1000;
      for (const w of speakable(text).split(/\s+/)) {
        const d = Math.max(0.16, w.length * 0.068);
        sched.current.push(...wordSchedule(w, t0, d));
        t0 += d + 0.05;
      }
      return;
    }
    queue.current.push(...parts);
    if (!speaking.current) nextDevice();
  };

  // ---- audio (his recorded voice, or HD voice buffers) ----
  const ensureCtx = () => {
    if (!audio.current) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      const ctx = new Ctx();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      analyser.connect(ctx.destination);
      audio.current = { ctx, analyser, src: null, playing: false };
    }
    if (audio.current.ctx.state === "suspended") audio.current.ctx.resume();
    return audio.current;
  };

  const playBuffer = (buf, { visemes } = {}) => new Promise((resolve) => {
    const a = ensureCtx();
    const src = a.ctx.createBufferSource();
    src.buffer = buf;
    if (visemes) {
      src.connect(a.ctx.destination);
      const t0 = performance.now() / 1000 + 0.03;
      visemes.visemes.forEach((v, i) => sched.current.push({
        t: t0 + visemes.vtimes[i] / 1000,
        end: t0 + (visemes.vtimes[i] + visemes.vdurations[i]) / 1000,
        shape: VISEME_SHAPE[v] || "mid",
      }));
    } else {
      src.connect(a.analyser);
      a.playing = true;
    }
    a.src = src;
    speaking.current = true;
    report("speaking");
    src.onended = () => { a.playing = false; speaking.current = false; report("idle"); resolve(); };
    src.start();
  });

  // iPhone / Safari only lets audio start after a tap: unlock on the visitor's first touch.
  useEffect(() => {
    const unlock = () => { try { ensureCtx(); } catch (_) {} };
    window.addEventListener("pointerdown", unlock, { once: true });
    return () => window.removeEventListener("pointerdown", unlock);
  }, []);

  const playClip = async (url) => {
    const a = ensureCtx();
    try { await a.ctx.resume(); } catch (_) {}
    if (a.ctx.state !== "running") throw new Error("audio locked");
    const res = await fetch(url);
    if (!res.ok) throw new Error("clip " + res.status);
    const buf = await a.ctx.decodeAudioData(await res.arrayBuffer());
    return playBuffer(buf);
  };

  const stop = () => {
    queue.current = [];
    sched.current = [];
    speaking.current = false;
    try { window.speechSynthesis && window.speechSynthesis.cancel(); } catch (_) {}
    try { audio.current && audio.current.src && audio.current.src.stop(); } catch (_) {}
    if (audio.current) audio.current.playing = false;
    report("idle");
  };

  const enableHd = async () => {
    if (hd.current || hdState === "loading") return;
    setHdState("loading");
    try {
      const a = ensureCtx();
      const mod = await import(/* @vite-ignore */ HEADTTS_URL);
      const t = new mod.HeadTTS({
        endpoints: ["webgpu", "wasm"], audioCtx: a.ctx, languages: ["en-us"], voices: [HD_VOICE],
        dtypeWebgpu: "fp16", dtypeWasm: "q8", defaultVoice: HD_VOICE, trace: 0,
      });
      await t.connect();
      t.setup({ voice: HD_VOICE, language: "en-us", speed: 1, audioEncoding: "wav" });
      t.onmessage = (m) => {
        if (m.type === "audio" && m.data && m.data.audio) playBuffer(m.data.audio, { visemes: m.data });
      };
      hd.current = t;
      setHdState("on");
    } catch (e) {
      setHdState("error");
    }
  };

  useImperativeHandle(ref, () => ({
    say(text) {
      if (!ready.current) return;
      stop();
      if (hd.current && hdState === "on") {
        report("speaking");
        try { hd.current.synthesize({ input: speakable(text) }); return; } catch (_) {}
      }
      sayDevice(text);
    },
    // Jackson's own recorded voice; falls back to the assistant voice reading `text`
    async sayClip(url, text) {
      if (!ready.current) return;
      stop();
      try { await playClip(url); } catch (_) { sayDevice(text); }
    },
    stop,
    listening(on) { listen.current = !!on; },
  }));

  const W = man ? man.width : 1;
  const H = man ? man.height : 1;
  const box = man && man.mouth && man.mouth.box;
  const eb = man && man.eyes && man.eyes.box;
  const pivot = man && man.pivot;
  const crop = man && man.view; // [x,y,w,h] of the base image to show (head + shoulders)
  const vw = crop ? crop[2] : W;
  const vh = crop ? crop[3] : H;

  return (
    <div
      style={{ position: "relative", height, borderRadius: 10, overflow: "hidden", background: "radial-gradient(ellipse at 50% 35%, #3a2f20 0%, #14110c 70%)", border: "1px solid #ffffff14", flexShrink: 0, display: "flex", justifyContent: "center" }}
      data-avatar-stage={status}
      data-avatar-kind="photo"
    >
      {man && (
        <div style={{ position: "relative", height: "100%", aspectRatio: `${vw} / ${vh}`, overflow: "hidden", ...(man.body ? {} : { WebkitMaskImage: EDGE_FADE, maskImage: EDGE_FADE }) }}>
          <div style={{ position: "absolute", width: pct(W, vw), height: pct(H, vh), left: crop ? `-${pct(crop[0], vw)}` : 0, top: crop ? `-${pct(crop[1], vh)}` : 0 }}>
            <div
              ref={headBox}
              style={{ position: "absolute", inset: 0, transformOrigin: pivot ? `${pct(pivot[0], W)} ${pct(pivot[1], H)}` : "50% 85%", willChange: "transform" }}
            >
              <img src={BASE + (man.head || man.base)} alt="Jackson, founder of JR Design Build (AI version)" draggable={false} style={{ position: "absolute", inset: 0, width: "100%", height: "100%" }} />
              {eb && (
                <img ref={eyesImg} src={BASE + man.eyes.blink} alt="" draggable={false}
                  style={{ position: "absolute", left: pct(eb[0], W), top: pct(eb[1], H), width: pct(eb[2], W), height: pct(eb[3], H), visibility: "hidden" }} />
              )}
              {box && <img ref={mouthImg} src={BASE + man.mouth.frames.slight} alt="" draggable={false} data-mouth
                style={{ position: "absolute", left: pct(box[0], W), top: pct(box[1], H), width: pct(box[2], W), height: pct(box[3], H), visibility: "hidden" }} />}
            </div>
            {man.body && (
              <div ref={bodyBox} style={{ position: "absolute", inset: 0, transformOrigin: "50% 100%", willChange: "transform" }}>
                <img src={BASE + man.body} alt="" draggable={false} style={{ position: "absolute", inset: 0, width: "100%", height: "100%" }} />
              </div>
            )}
          </div>
        </div>
      )}
      {status === "loading" && <div style={stageNote}>Loading…</div>}
      {status === "error" && <div style={stageNote}>The assistant's picture couldn't load — the chat still works.</div>}
      {status === "ready" && (
        <>
          <div style={badge}>AI version of Jackson</div>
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
        </>
      )}
    </div>
  );
});

const stageNote = {
  position: "absolute", left: 10, right: 10, bottom: 10, textAlign: "center",
  color: "#e7dcc4", fontSize: 12, background: "#0008", borderRadius: 6, padding: "6px 8px",
};
const badge = {
  position: "absolute", left: 8, top: 8, background: "#0009", color: "#f2ece0", borderRadius: 10,
  padding: "3px 8px", fontSize: 10, letterSpacing: 0.3,
};
const hdBtn = (s) => ({
  position: "absolute", right: 8, top: 8, background: s === "on" ? "#c9a25e" : "#0009",
  color: s === "on" ? "#0c0a08" : "#f2ece0", border: "1px solid #c9a25e66", borderRadius: 14,
  padding: "4px 10px", fontSize: 11, cursor: s === "off" || s === "error" ? "pointer" : "default",
});

export default PhotoAvatar;
