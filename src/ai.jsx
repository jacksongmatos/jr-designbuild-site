import React, { Suspense, lazy, useEffect, useRef, useState } from "react";
import { navigate } from "./nav";

/*
 * Floating AI assistant for JR Design Build.
 *  - "Estimate" tab: upload room photos + a few fields -> POST /api/estimate
 *    (Claude Opus 4.8 vision). Returns a structured price range.
 *  - "Ask JR" tab: locked concierge chat -> POST /api/chat.
 * Degrades gracefully: if ANTHROPIC_API_KEY isn't set yet (503) or the
 * functions aren't deployed, it shows a friendly fallback to the instant
 * tools / consultation instead of erroring.
 *
 * Opens on its own button, or when any code dispatches:
 *   window.dispatchEvent(new CustomEvent("jr:ai", { detail: { tab, ...prefill } }))
 */

// 3D avatar + voice: its own chunk, loaded only when the visitor turns it on.
const AvatarStage = lazy(() => import("./avatar.jsx"));
// Jackson's 2D talking photo (live). Used instead of the 3D character when its files are published.
const PhotoAvatar = lazy(() => import("./photoAvatar.jsx"));
const PHOTO_MANIFEST = "/avatar/jackson/manifest.json";
function usePhotoAvatar() {
  const [ok, setOk] = useState(null); // null = still checking
  useEffect(() => {
    if (!AVATAR_ENABLED) return undefined;
    let alive = true;
    fetch(PHOTO_MANIFEST)
      .then((r) => (r.ok && /json/.test(r.headers.get("content-type") || "") ? r.json() : null))
      .then((m) => { if (alive) setOk(!!(m && m.base)); })
      .catch(() => { if (alive) setOk(false); });
    return () => { alive = false; };
  }, []);
  return ok;
}
// Voice + avatar paused (Jackson, 12/13/2026: "tira o avatar por agora e o audio, fazemos depois").
// Flip to true to bring back the toggle, the avatar and the spoken intro.
const AVATAR_ENABLED = false;
const VOICE_PREF = "jr_chat_voice";
// Jackson's welcome video (his photo + his voice, generated once). Shown only when the file exists.
const WELCOME_VIDEO = "/avatar/welcome.mp4";
const WELCOME_POSTER = "/avatar/welcome.jpg";
function useWelcomeVideo() {
  const [ok, setOk] = useState(false);
  useEffect(() => {
    if (!AVATAR_ENABLED) return undefined;
    let alive = true;
    fetch(WELCOME_VIDEO, { method: "HEAD" })
      .then((r) => { if (alive && r.ok && /video\//.test(r.headers.get("content-type") || "")) setOk(true); })
      .catch(() => {});
    return () => { alive = false; };
  }, []);
  return ok;
}

function WelcomeVideo({ onDone }) {
  const [closed, setClosed] = useState(false);
  if (closed) return null;
  const finish = () => { setClosed(true); if (onDone) onDone(); };
  return (
    <div style={{ position: "relative", borderRadius: 10, overflow: "hidden", border: "1px solid #c9a25e55", marginBottom: 8, flexShrink: 0, background: "#000" }} data-welcome-video>
      <video
        src={WELCOME_VIDEO}
        poster={WELCOME_POSTER}
        controls
        playsInline
        preload="metadata"
        onEnded={finish}
        style={{ width: "100%", maxHeight: 220, display: "block", background: "#000" }}
      />
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "6px 10px", background: "#14110c" }}>
        <span style={{ fontSize: 11, color: "#c9b48a" }}>A word from Jackson, founder · AI version</span>
        <button type="button" onClick={finish} style={{ background: "none", border: "1px solid #ffffff22", color: "#f2ece0", borderRadius: 12, padding: "3px 10px", fontSize: 11, cursor: "pointer" }}>Skip ›</button>
      </div>
    </div>
  );
}
const readVoicePref = () => {
  try { return localStorage.getItem(VOICE_PREF) !== "0"; } catch (_) { return true; }
};
const saveVoicePref = (on) => {
  try { localStorage.setItem(VOICE_PREF, on ? "1" : "0"); } catch (_) {}
};

// Speech-to-text in the browser (Chrome / Edge / Safari). Free, no server.
function useMic(onText) {
  const rec = useRef(null);
  const [listening, setListening] = useState(false);
  const Ctor = typeof window !== "undefined" ? (window.SpeechRecognition || window.webkitSpeechRecognition) : null;
  const start = () => {
    if (!Ctor || listening) return;
    const r = new Ctor();
    r.lang = "en-US";
    r.interimResults = false;
    r.maxAlternatives = 1;
    r.onresult = (e) => {
      const t = e.results && e.results[0] && e.results[0][0] ? e.results[0][0].transcript : "";
      if (t) onText(t);
    };
    r.onend = () => setListening(false);
    r.onerror = () => setListening(false);
    rec.current = r;
    setListening(true);
    try { r.start(); } catch (_) { setListening(false); }
  };
  const stop = () => { try { rec.current && rec.current.stop(); } catch (_) {} setListening(false); };
  return { supported: !!Ctor, listening, start, stop };
}

const GOLD = "#c9a25e";
const INK = "#0c0a08";
const CITY_GROUPS = [
  {
    label: "Peninsula — San Mateo County",
    cities: [
      "South San Francisco", "Daly City", "Colma", "Brisbane", "San Bruno",
      "Millbrae", "Burlingame", "Hillsborough", "San Mateo", "Foster City",
      "Belmont", "San Carlos", "Redwood City", "Emerald Hills", "Menlo Park",
      "Atherton", "Woodside", "Portola Valley", "East Palo Alto", "Pacifica",
      "Half Moon Bay", "El Granada", "Moss Beach", "Montara",
    ],
  },
  { label: "San Francisco", cities: ["San Francisco"] },
  {
    label: "South Bay — Santa Clara County",
    cities: [
      "Palo Alto", "Mountain View", "Los Altos", "Los Altos Hills", "Sunnyvale",
      "Cupertino", "Santa Clara", "San Jose", "Campbell", "Saratoga",
      "Los Gatos", "Milpitas",
    ],
  },
  {
    label: "East Bay",
    cities: [
      "Oakland", "Berkeley", "Alameda", "Emeryville", "Piedmont", "San Leandro",
      "Castro Valley", "Hayward", "Union City", "Newark", "Fremont",
      "Richmond", "El Cerrito", "Walnut Creek", "Concord", "Lafayette",
      "Orinda", "Moraga", "Danville", "San Ramon", "Dublin", "Pleasanton",
      "Livermore",
    ],
  },
  {
    label: "North Bay",
    cities: [
      "Sausalito", "Mill Valley", "Tiburon", "Corte Madera", "Larkspur",
      "San Rafael", "Novato", "Petaluma", "Santa Rosa", "Napa", "Vallejo",
      "Fairfield",
    ],
  },
  { label: "Elsewhere", cities: ["Other Bay Area"] },
];
const CITIES = CITY_GROUPS.flatMap((g) => g.cities);
const TYPES = ["ADU", "Kitchen", "Bathroom", "Addition", "Whole-Home Remodel"];
// Slider range + sensible default size (sqft) per project type
const SIZE_BY_TYPE = {
  "ADU": { min: 150, max: 1200, step: 10, def: 600 },
  "Kitchen": { min: 40, max: 500, step: 5, def: 180 },
  "Bathroom": { min: 20, max: 200, step: 5, def: 60 },
  "Addition": { min: 100, max: 1500, step: 10, def: 400 },
  "Whole-Home Remodel": { min: 500, max: 5000, step: 50, def: 1800 },
};
const sizeRange = (t) => SIZE_BY_TYPE[t] || { min: 20, max: 4000, step: 10, def: 400 };
const clampSize = (n, t) => {
  const r = sizeRange(t);
  return Math.min(r.max, Math.max(r.min, Number(n) || r.def));
};
const FINISHES = ["Standard", "Premium", "Luxury"];
const usd = (n) => "$" + Math.round(Number(n) || 0).toLocaleString();

function fileToImage(file, max = 1280) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      let w = img.width, h = img.height;
      const s = Math.min(1, max / Math.max(w, h));
      w = Math.round(w * s); h = Math.round(h * s);
      const c = document.createElement("canvas");
      c.width = w; c.height = h;
      c.getContext("2d").drawImage(img, 0, 0, w, h);
      const dataUrl = c.toDataURL("image/jpeg", 0.82);
      resolve({ media_type: "image/jpeg", data: dataUrl.split(",")[1], preview: dataUrl });
    };
    img.onerror = reject;
    img.src = url;
  });
}

const st = {
  fab: {
    position: "fixed", right: 22, bottom: 22, zIndex: 80,
    display: "flex", alignItems: "center", gap: 10,
    background: GOLD, color: INK, border: "none", borderRadius: 40,
    padding: "14px 20px", fontSize: 12, letterSpacing: 1.5, fontWeight: 700,
    textTransform: "uppercase", cursor: "pointer",
    boxShadow: "0 14px 36px -10px rgba(201,162,94,.6)",
  },
  panel: {
    position: "fixed", right: 18, bottom: 18, zIndex: 81,
    width: "min(400px, calc(100vw - 36px))", maxHeight: "min(76vh, 680px)",
    display: "flex", flexDirection: "column",
    background: "#100d0a", border: "1px solid #c9a25e33", borderRadius: 14,
    boxShadow: "0 30px 80px #000000cc", overflow: "hidden",
    fontFamily: "'Archivo', system-ui, sans-serif",
  },
  head: {
    display: "flex", alignItems: "center", justifyContent: "space-between",
    padding: "14px 16px", borderBottom: "1px solid #ffffff12",
    background: "radial-gradient(120% 120% at 80% 0%, #1a140b, #100d0a)",
  },
  tabs: { display: "flex", gap: 6 },
  tab: (a) => ({
    padding: "7px 14px", borderRadius: 20, fontSize: 11, letterSpacing: 1,
    textTransform: "uppercase", cursor: "pointer",
    border: "1px solid " + (a ? GOLD : "#ffffff22"),
    background: a ? GOLD : "transparent", color: a ? INK : "#ece6db",
  }),
  body: { padding: 16, overflowY: "auto", flex: 1 },
  label: {
    display: "block", fontSize: 10, letterSpacing: 1.5, textTransform: "uppercase",
    color: "#c9b48a", margin: "0 0 6px",
  },
  input: {
    width: "100%", background: "#ffffff0c", border: "1px solid #ffffff22",
    borderRadius: 6, padding: "10px 12px", color: "#fff", fontSize: 14,
    outline: "none", marginBottom: 12,
  },
  btn: {
    background: GOLD, color: INK, border: "none", borderRadius: 4,
    padding: "12px 18px", fontSize: 11, letterSpacing: 1.5, fontWeight: 700,
    textTransform: "uppercase", cursor: "pointer", width: "100%",
  },
  ghost: {
    background: "transparent", color: "#f3e3be", border: "1px solid #c9a25e88",
    borderRadius: 4, padding: "11px 16px", fontSize: 11, letterSpacing: 1.5,
    fontWeight: 600, textTransform: "uppercase", cursor: "pointer",
    textDecoration: "none", display: "inline-block",
  },
  big: { fontFamily: "'Bodoni Moda', serif", fontSize: 34, color: GOLD, lineHeight: 1.1 },
  note: { fontSize: 12.5, color: "#c9b48a", lineHeight: 1.6 },
  voiceToggle: (on) => ({
    background: on ? GOLD : "#ffffff10", color: on ? INK : "#f2ece0",
    border: "1px solid " + (on ? GOLD : "#ffffff22"), borderRadius: 16,
    padding: "5px 12px", fontSize: 11.5, cursor: "pointer",
  }),
  msgUser: {
    alignSelf: "flex-end", background: GOLD, color: INK, borderRadius: "12px 12px 2px 12px",
    padding: "9px 13px", fontSize: 14, maxWidth: "85%",
  },
  msgBot: {
    alignSelf: "flex-start", background: "#ffffff0e", color: "#f2ece0",
    borderRadius: "12px 12px 12px 2px", padding: "9px 13px", fontSize: 14,
    maxWidth: "90%", lineHeight: 1.5,
  },
};

function Fallback({ err }) {
  return (
    <div style={{ textAlign: "center", padding: "10px 4px" }}>
      <div style={{ fontSize: 30 }}>✨</div>
      <p style={{ ...st.note, margin: "10px 0 16px" }}>
        {err === "ai_unconfigured"
          ? "The AI assistant isn't active yet (missing API key)."
          : "The AI assistant is unavailable right now."}{" "}
        In the meantime, use the instant estimator or book your free consultation.
      </p>
      <div style={{ display: "flex", gap: 10, justifyContent: "center", flexWrap: "wrap" }}>
        <a href="/tools" onClick={(e) => { e.preventDefault(); navigate("tools"); }} style={st.ghost}>Instant tools</a>
        <a href="/contact" onClick={(e) => { e.preventDefault(); navigate("contact"); }} style={{ ...st.ghost, background: GOLD, color: INK, border: "none" }}>
          Book a consult
        </a>
      </div>
    </div>
  );
}

const normTxt = (s) =>
  String(s).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");

// Shared look for the custom dropdowns (city / project / finish)
const ddBox = {
  position: "absolute", top: "100%", left: 0, right: 0, zIndex: 6,
  marginTop: 4, maxHeight: 230, overflowY: "auto",
  background: "#17120c", border: "1px solid #c9a25e44", borderRadius: 8,
  boxShadow: "0 18px 40px #000000aa",
};
const ddOpt = (selected, hovered) => ({
  padding: "9px 12px", fontSize: 14, cursor: "pointer",
  color: selected ? GOLD : "#f2ece0",
  background: hovered ? "#c9a25e22" : "transparent",
});

/* Simple styled dropdown for short option lists (Project / Finish) —
   same menu look as the city picker, no search box. */
function StyledSelect({ value, options, onChange, ariaLabel }) {
  const [open, setOpen] = useState(false);
  const [hover, setHover] = useState(-1);
  return (
    <div style={{ position: "relative", marginBottom: 12 }}>
      <button type="button" aria-label={ariaLabel}
        onClick={() => setOpen((o) => !o)}
        onBlur={() => setOpen(false)}
        onKeyDown={(e) => { if (e.key === "Escape") setOpen(false); }}
        style={{
          ...st.input, marginBottom: 0, textAlign: "left", cursor: "pointer",
          fontFamily: "inherit", display: "flex", alignItems: "center",
          justifyContent: "space-between", gap: 8,
        }}>
        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{value}</span>
        <span style={{ color: GOLD, fontSize: 10, transform: open ? "rotate(180deg)" : "none", transition: "transform .15s" }}>▼</span>
      </button>
      {open && (
        <div style={ddBox}>
          {options.map((o, k) => (
            <div key={o}
              onMouseDown={(e) => { e.preventDefault(); onChange(o); setOpen(false); }}
              onMouseEnter={() => setHover(k)}
              style={ddOpt(o === value, hover === k)}>
              {o}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/* Searchable city picker — type to filter, or pick from the grouped list.
   Free-typed cities are accepted (the estimate API takes any Bay Area city). */
function CityPicker({ value, onChange }) {
  const [q, setQ] = useState(value);
  const [open, setOpen] = useState(false);
  const [hover, setHover] = useState(-1);
  useEffect(() => { setQ(value); }, [value]);

  const searching = open && q.trim() && normTxt(q) !== normTxt(value);
  const matches = searching
    ? CITIES.filter((c) => normTxt(c).includes(normTxt(q.trim())))
    : null;

  const commit = (c) => { onChange(c); setQ(c); setOpen(false); };
  const onBlur = () => {
    const t = q.trim();
    if (t && normTxt(t) !== normTxt(value)) {
      const exact = CITIES.find((c) => normTxt(c) === normTxt(t));
      onChange(exact || t);
    } else if (!t) {
      setQ(value);
    }
    setOpen(false);
  };

  let i = -1;
  const opt = (c, k) => (
    <div key={c}
      onMouseDown={(e) => { e.preventDefault(); commit(c); }}
      onMouseEnter={() => setHover(k)}
      style={ddOpt(c === value, hover === k)}>
      {c}
    </div>
  );

  return (
    <div style={{ position: "relative", marginBottom: 12 }}>
      <input
        style={{ ...st.input, marginBottom: 0 }}
        value={q}
        placeholder="Type to search…"
        aria-label="City"
        onFocus={(e) => { setOpen(true); e.target.select(); }}
        onBlur={onBlur}
        onChange={(e) => { setQ(e.target.value); setOpen(true); setHover(-1); }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            if (matches && matches.length) commit(matches[0]);
            else e.target.blur();
          }
          if (e.key === "Escape") { setQ(value); setOpen(false); }
        }}
      />
      {open && (
        <div style={ddBox}>
          {matches ? (
            matches.length ? (
              matches.map((c) => { i++; return opt(c, i); })
            ) : (
              <div style={{ padding: "10px 12px", fontSize: 13, color: "#c9b48a", lineHeight: 1.5 }}>
                Not on the list? No problem — we serve the whole Bay Area. Just finish typing your city.
              </div>
            )
          ) : (
            CITY_GROUPS.map((g) => (
              <div key={g.label}>
                <div style={{ padding: "9px 12px 3px", fontSize: 9.5, letterSpacing: 1.4, textTransform: "uppercase", color: "#c9b48a" }}>
                  {g.label}
                </div>
                {g.cities.map((c) => { i++; return opt(c, i); })}
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}

function EstimateTab({ prefill }) {
  // Prefill may send a short label (e.g. "Whole-Home") — match it to a known type.
  const initialType =
    TYPES.find((t) => t === prefill.projectType) ||
    TYPES.find((t) => prefill.projectType && t.startsWith(prefill.projectType)) ||
    "ADU";
  const [type, setType] = useState(initialType);
  const [finish, setFinish] = useState(prefill.finish ? cap(prefill.finish) : "Premium");
  const [city, setCity] = useState(prefill.city || CITIES[0]);
  const [size, setSize] = useState(clampSize(prefill.size || sizeRange(initialType).def, initialType));
  const pickType = (t) => { setType(t); setSize(sizeRange(t).def); };
  const [notes, setNotes] = useState("");
  const [imgs, setImgs] = useState([]);
  const [loading, setLoading] = useState(false);
  const [res, setRes] = useState(null);
  const [err, setErr] = useState(null);

  const onFiles = async (e) => {
    const files = Array.from(e.target.files || []).slice(0, 4);
    const out = [];
    for (const f of files) {
      try { out.push(await fileToImage(f)); } catch (_) {}
    }
    setImgs(out);
  };

  const run = async () => {
    setLoading(true); setErr(null); setRes(null);
    try {
      const r = await fetch("/api/estimate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          projectType: type, finish: finish.toLowerCase(), city, size, notes,
          images: imgs.map((i) => ({ media_type: i.media_type, data: i.data })),
        }),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) { setErr(data.error || "error"); return; }
      setRes(data.estimate);
    } catch (e) {
      setErr("network");
    } finally {
      setLoading(false);
    }
  };

  if (err) return <Fallback err={err} />;

  return (
    <div>
      <p style={{ ...st.note, marginTop: 0 }}>
        Add a few photos of the space — we read scope & condition and return a preliminary Bay Area range.
      </p>
      <span style={st.label}>Project</span>
      <StyledSelect ariaLabel="Project" value={type} options={TYPES} onChange={pickType} />
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
        <div>
          <span style={st.label}>Finish</span>
          <StyledSelect ariaLabel="Finish" value={finish} options={FINISHES} onChange={setFinish} />
        </div>
        <div>
          <span style={st.label}>City</span>
          <CityPicker value={city} onChange={setCity} />
        </div>
      </div>
      <span style={st.label}>Approx. size — {size} sqft</span>
      <input type="range" min={sizeRange(type).min} max={sizeRange(type).max}
        step={sizeRange(type).step} value={size}
        onChange={(e) => setSize(Number(e.target.value))}
        style={{ width: "100%", accentColor: GOLD, marginBottom: 12 }} />
      <span style={st.label}>Photos (up to 4)</span>
      <input type="file" accept="image/*" multiple onChange={onFiles}
        style={{ ...st.input, padding: 8 }} />
      {imgs.length > 0 && (
        <div style={{ display: "flex", gap: 6, marginBottom: 12, flexWrap: "wrap" }}>
          {imgs.map((i, k) => (
            <img key={k} src={i.preview} alt="" width={52} height={52}
              style={{ objectFit: "cover", borderRadius: 6, border: "1px solid #ffffff22" }} />
          ))}
        </div>
      )}
      <span style={st.label}>Notes (optional)</span>
      <textarea style={{ ...st.input, minHeight: 60, resize: "vertical" }}
        placeholder="Anything specific about scope, timeline, budget…"
        value={notes} onChange={(e) => setNotes(e.target.value)} />
      <button style={{ ...st.btn, opacity: loading ? 0.6 : 1 }} disabled={loading} onClick={run}>
        {loading ? "Analyzing…" : "Get preliminary estimate ✨"}
      </button>

      {res && (
        <div style={{ marginTop: 18, borderTop: "1px solid #c9a25e22", paddingTop: 16 }}>
          <span style={st.label}>Estimated investment</span>
          <div style={st.big}>{usd(res.rangeLow)} – {usd(res.rangeHigh)}</div>
          {res.confidence && (
            <div style={{ ...st.note, marginTop: 4 }}>Confidence: {res.confidence}</div>
          )}
          {res.summary && (
            <p style={{ color: "#f2ece0", fontSize: 14, lineHeight: 1.6, margin: "12px 0" }}>
              {res.summary}
            </p>
          )}
          {Array.isArray(res.lineItems) && res.lineItems.length > 0 && (
            <div style={{ margin: "10px 0" }}>
              {res.lineItems.map((li, k) => (
                <div key={k} style={{ display: "flex", justifyContent: "space-between", fontSize: 13, padding: "4px 0", color: "#e0d8c8" }}>
                  <span>{li.label}</span><span style={{ color: GOLD }}>{usd(li.amount)}</span>
                </div>
              ))}
            </div>
          )}
          {Array.isArray(res.assumptions) && res.assumptions.length > 0 && (
            <ul style={{ margin: "8px 0 0", paddingLeft: 18, color: "#c9b48a", fontSize: 12.5, lineHeight: 1.6 }}>
              {res.assumptions.map((a, k) => <li key={k}>{a}</li>)}
            </ul>
          )}
          <p style={{ ...st.note, marginTop: 12 }}>
            {res.disclaimer || "Non-binding estimate. Book a free consultation for exact numbers."}
          </p>
          <a href="/contact" onClick={(e) => { e.preventDefault(); navigate("contact"); }} data-analytics="book_consultation" style={{ ...st.btn, display: "block", textAlign: "center", textDecoration: "none", marginTop: 12 }}>
            Book my free consultation →
          </a>
        </div>
      )}
    </div>
  );
}

const INTAKE_FIELDS = [
  { key: "name", label: "Full name", placeholder: "e.g. John Smith" },
  { key: "phone", label: "Phone", placeholder: "(650) 555-1234" },
  { key: "email", label: "Email", placeholder: "you@email.com" },
  { key: "address", label: "Project address", placeholder: "Street, city" },
  { key: "scope", label: "Project scope", placeholder: "e.g. kitchen, bathroom, ADU, addition…" },
];

function ChatTab() {
  const [phase, setPhase] = useState("form"); // form | chat
  const phaseRef = useRef("form");
  useEffect(() => { phaseRef.current = phase; }, [phase]);
  const [form, setForm] = useState({ name: "", phone: "", email: "", address: "", scope: "" });
  const [errors, setErrors] = useState({});
  const [submitting, setSubmitting] = useState(false);
  const intakeRef = useRef(null);
  const chatToken = useRef(null);
  // The whole conversation goes to the JR team (CRM lead ▸ 💬 Website chat) to review and call back.
  const logChat = (list) => {
    if (!chatToken.current) return;
    try {
      fetch("/api/chat-log", {
        method: "POST",
        headers: { "content-type": "application/json" },
        keepalive: true,
        body: JSON.stringify({
          token: chatToken.current, name: form.name, phone: form.phone, email: form.email,
          project: form.scope, messages: list,
        }),
      }).catch(() => {});
    } catch (_) {}
  };

  const [msgs, setMsgs] = useState([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState(null);
  const scroller = useRef(null);
  const [voiceOnPref, setVoiceOn] = useState(readVoicePref);
  const voiceOn = AVATAR_ENABLED && voiceOnPref;
  const hasWelcome = useWelcomeVideo();
  const hasPhoto = usePhotoAvatar();
  const avatar = useRef(null);
  const toggleVoice = () => {
    const on = !voiceOn;
    setVoiceOn(on);
    saveVoicePref(on);
    if (!on && avatar.current) avatar.current.stop();
  };
  const speak = (text) => { if (voiceOn && avatar.current) avatar.current.say(text); };

  const setField = (k) => (e) => {
    setForm((p) => ({ ...p, [k]: e.target.value }));
    setErrors((p) => ({ ...p, [k]: false }));
  };

  useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
  }, [msgs, loading]);

  const startChat = async () => {
    if (submitting) return;
    const errs = {};
    INTAKE_FIELDS.forEach((f) => { if (!form[f.key].trim()) errs[f.key] = true; });
    setErrors(errs);
    if (Object.keys(errs).length) return; // no blanks — can't run a proper intake

    // Phone and e-mail typed in each other's box (a real test on 12/12/2026): swap them back.
    if (/@/.test(form.phone) && !/@/.test(form.email) && /\d{7,}/.test(form.email.replace(/\D/g, ""))) {
      const ph = form.email, em = form.phone;
      form.phone = ph; form.email = em;
      setForm((p) => ({ ...p, phone: ph, email: em }));
    }

    setSubmitting(true);
    // Save the lead + alert the team immediately, so nothing is lost.
    try {
      await fetch("/api/lead", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: form.name, phone: form.phone, email: form.email,
          address: form.address, projectType: form.scope, notes: form.scope,
          source: "Website chat",
        }),
      });
      // GA4 conversion: chat intake lead (no-op until Measurement ID is set).
      if (typeof window !== "undefined" && typeof window.gtag === "function") {
        window.gtag("event", "generate_lead", { event_category: "engagement", event_label: "Website chat" });
      }
    } catch (_) { /* non-blocking — still proceed to chat */ }

    // Keep the collected details as hidden context for the AI.
    intakeRef.current = `[Intake already completed and saved — Name: ${form.name}; Phone: ${form.phone}; Email: ${form.email}; Address: ${form.address}; Project: ${form.scope}. Do not ask for these again and do not call submit_lead again unless something changes. Just help with the project.]`;
    const first = form.name.trim().split(/\s+/)[0];
    const hello = [{ role: "assistant", content: `Thanks, ${first}! Tell me more about your ${form.scope} project — what would you like to do, and when are you hoping to start? The JR team receives and reviews this whole conversation and will contact you as soon as possible.` }];
    try { chatToken.current = (window.crypto && window.crypto.randomUUID) ? window.crypto.randomUUID() : null; } catch (_) { chatToken.current = null; }
    setMsgs(hello);
    logChat(hello);
    setPhase("chat");
    if (avatar.current) avatar.current.stop();
    speak(hello[0].content);
    setSubmitting(false);
  };

  const send = async (spoken) => {
    const text = (typeof spoken === "string" ? spoken : input).trim();
    if (!text || loading) return;
    const next = [...msgs, { role: "user", content: text }];
    setMsgs(next); setInput(""); setLoading(true); setErr(null);
    logChat(next);
    try {
      const convo = [{ role: "user", content: intakeRef.current || "" }, ...next];
      const r = await fetch("/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ messages: convo }),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) { setErr(data.error || "error"); return; }
      const done = [...next, { role: "assistant", content: data.reply }];
      setMsgs(done);
      logChat(done);
      if (data.faq && voiceOn && avatar.current && avatar.current.sayClip) {
        avatar.current.sayClip(`/avatar/jackson/faq/${data.faq}.m4a`, data.say || data.reply);
      } else speak(data.reply);
    } catch (e) {
      setErr("network");
    } finally {
      setLoading(false);
    }
  };

  const mic = useMic((t) => send(t));
  useEffect(() => { if (avatar.current) avatar.current.listening(mic.listening); }, [mic.listening]);

  if (err) return <Fallback err={err} />;

  const INTRO = "Hi, welcome to JR Design Build! I'm JR's AI assistant. To start our conversation and help you with your project, please fill in the details below: your name, phone, email, the project address, and what you'd like to do. Then tap Start.";
  const introDone = useRef(false);
  // Jackson's own recorded opening (his real voice), then the assistant asks for the details.
  const INTRO_CLIP = "/avatar/jackson/intro.m4a";
  const FILL = "To start, please fill in the details below: your name, phone, email, the project address, and what you'd like to do. Then tap Start.";
  const sayIntro = async () => {
    if (introDone.current || phase !== "form") return;
    introDone.current = true;
    const a = avatar.current;
    if (!voiceOn || !a) return;
    if (hasPhoto && !hasWelcome && a.sayClip) {
      await a.sayClip(INTRO_CLIP, INTRO);
      if (avatar.current && phaseRef.current === "form") avatar.current.say(FILL);
    } else speak(hasWelcome ? FILL : INTRO);
  };
  const short = typeof window !== "undefined" && window.innerHeight < 760;
  const topBar = !AVATAR_ENABLED ? (
    <div style={{ fontSize: 10.5, color: "#a99a80", margin: "0 2px 8px", flexShrink: 0 }}>
      You're talking with JR's AI assistant, not a person. It can make mistakes — the JR team confirms everything.
    </div>
  ) : (
    <>
      <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 8, flexShrink: 0 }}>
        <button
          type="button"
          onClick={toggleVoice}
          style={st.voiceToggle(voiceOn)}
          title={voiceOn ? "Turn off the assistant's voice and avatar" : "Talk with an assistant that answers out loud"}
          data-voice-toggle={voiceOn ? "on" : "off"}
        >
          {voiceOn ? "🔊 Voice & avatar on" : "🔈 Voice & avatar"}
        </button>
      </div>
      {phase === "form" && hasWelcome && <WelcomeVideo onDone={sayIntro} />}
      {voiceOn && (
        <Suspense fallback={<div style={{ height: 150, borderRadius: 10, background: "#14110c", flexShrink: 0 }} />}>
          {hasPhoto === null ? null : (() => { const Stage = hasPhoto ? PhotoAvatar : AvatarStage; return (
          <Stage
            ref={avatar}
            height={phase === "form" ? (short ? 130 : 160) : (short ? 150 : 190)}
            onState={(s) => {
              if (s !== "ready") return;
              if (phase === "form" && !hasWelcome) sayIntro();
              else if (phase === "chat" && msgs.length === 1 && msgs[0].role === "assistant") speak(msgs[0].content);
            }}
          />
          ); })()}
          <div style={{ fontSize: 10.5, color: "#a99a80", margin: "6px 2px 8px", flexShrink: 0 }}>
            You're talking with JR's AI assistant, not a person. It can make mistakes — the JR team confirms everything.
          </div>
        </Suspense>
      )}
    </>
  );

  // ---- Phase 1: intake form ----
  if (phase === "form") {
    const missing = Object.values(errors).some(Boolean);
    return (
      <div style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0 }}>
        {topBar}
        <div style={{ flex: 1, minHeight: 0, overflowY: "auto", paddingBottom: 8 }}>
          <p style={{ ...st.note, marginTop: 0, marginBottom: 16, color: "#e7dcc4" }}>
            Welcome to JR Design Build. So we can help you properly, I just need a few details first —
            that way the JR team has your contact even if the connection drops. Then we'll continue in chat.
          </p>
          {INTAKE_FIELDS.map((f) => (
            <div key={f.key}>
              <span style={st.label}>{f.label}</span>
              <input
                style={{ ...st.input, marginBottom: errors[f.key] ? 4 : 12, borderColor: errors[f.key] ? "#cf6a5a" : "#ffffff22" }}
                placeholder={f.placeholder}
                value={form[f.key]}
                onChange={setField(f.key)}
                onKeyDown={(e) => { if (e.key === "Enter" && f.key === "scope") startChat(); }}
              />
              {errors[f.key] && <div style={{ color: "#cf8a5a", fontSize: 11.5, marginBottom: 12 }}>Please fill in this field to continue.</div>}
            </div>
          ))}
          {missing && (
            <div style={{ color: "#cf8a5a", fontSize: 12.5, marginBottom: 10 }}>
              We need all the details to help you properly.
            </div>
          )}
        </div>
        <button
          style={{ ...st.btn, opacity: submitting ? 0.6 : 1 }}
          disabled={submitting}
          onClick={startChat}
        >
          {submitting ? "Sending…" : "Start →"}
        </button>
      </div>
    );
  }

  // ---- Phase 2: chat ----
  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", flex: 1, minHeight: 0 }}>
      {topBar}
      <div ref={scroller} style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", gap: 10, overflowY: "auto", paddingBottom: 10 }}>
        {msgs.map((m, k) => (
          <div key={k} style={m.role === "user" ? st.msgUser : st.msgBot}>{m.content}</div>
        ))}
        {loading && <div style={st.msgBot}>…</div>}
      </div>
      <div style={{ display: "flex", gap: 8, paddingTop: 8, borderTop: "1px solid #ffffff12" }}>
        <input
          style={{ ...st.input, marginBottom: 0 }}
          placeholder="Ask about your project…"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && send()}
        />
        {mic.supported && (
          <button
            type="button"
            style={{ ...st.btn, width: "auto", padding: "0 12px", whiteSpace: "nowrap", flexShrink: 0, background: mic.listening ? "#cf6a5a" : "#ffffff14", color: mic.listening ? "#fff" : "#f2ece0" }}
            onClick={() => { if (avatar.current) avatar.current.stop(); mic.listening ? mic.stop() : mic.start(); }}
            title={mic.listening ? "Stop listening" : "Speak your question"}
            aria-label={mic.listening ? "Stop listening" : "Speak your question"}
            data-mic={mic.listening ? "on" : "off"}
          >
            {mic.listening ? "■ Stop" : "🎙 Speak"}
          </button>
        )}
        <button style={{ ...st.btn, width: "auto", padding: "0 14px", whiteSpace: "nowrap", flexShrink: 0 }} onClick={() => send()} aria-label="Send">Send →</button>
      </div>
    </div>
  );
}

function cap(s) {
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}

export default function AiAssistant() {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState("chat");
  const [prefill, setPrefill] = useState({});

  useEffect(() => {
    const onEvt = (e) => {
      const d = (e && e.detail) || {};
      setPrefill(d);
      setTab(d.tab === "estimate" ? "estimate" : "chat");
      setOpen(true);
    };
    window.addEventListener("jr:ai", onEvt);
    return () => window.removeEventListener("jr:ai", onEvt);
  }, []);

  if (!open) {
    return (
      <button style={st.fab} onClick={() => setOpen(true)} aria-label="Open AI assistant" data-analytics="talk_with_jr">
        <span style={{ fontSize: 15 }}>✨</span> Talk with JR
      </button>
    );
  }

  return (
    <div style={st.panel} role="dialog" aria-label="JR Design Build AI assistant">
      <div style={st.head}>
        <div style={st.tabs}>
          <button style={st.tab(tab === "chat")} onClick={() => setTab("chat")}>Talk with JR</button>
          <button style={st.tab(tab === "estimate")} onClick={() => setTab("estimate")}>Preliminary estimate</button>
        </div>
        <button
          onClick={() => setOpen(false)}
          aria-label="Close"
          style={{ background: "none", border: "none", color: "#fff", fontSize: 20, cursor: "pointer", lineHeight: 1 }}
        >
          ✕
        </button>
      </div>
      <div style={{ ...st.body, display: tab === "chat" ? "flex" : "block", flexDirection: "column" }}>
        {tab === "estimate" ? <EstimateTab prefill={prefill} /> : <ChatTab />}
      </div>
    </div>
  );
}
