// Cloudflare Pages Function — POST /api/chat-log
// Keeps the whole "Talk with JR" conversation so the JR team can review it and call back.
// Body: { token (uuid made by the browser), name, phone, email, project, messages: [{role, content}] }.
// Writes through the Supabase RPC website_chat_log (SECURITY DEFINER, keyed by the token).
// Never breaks the chat: any failure answers { ok: false } with status 200.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json", "access-control-allow-origin": "*" },
  });
}

export function onRequestOptions() {
  return new Response(null, {
    status: 204,
    headers: {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "POST,OPTIONS",
      "access-control-allow-headers": "content-type",
    },
  });
}

export function cleanMessages(list) {
  return (Array.isArray(list) ? list : [])
    .filter((m) => m && (m.role === "user" || m.role === "assistant") && m.content)
    .map((m) => ({ role: m.role, content: String(m.content).slice(0, 4000) }))
    .slice(-80);
}

export async function onRequestPost({ request, env }) {
  let b;
  try { b = await request.json(); } catch { return json({ ok: false, error: "bad_json" }, 400); }
  if (!b || !UUID.test(String(b.token || ""))) return json({ ok: false, error: "bad_token" }, 400);
  if (!env.SUPABASE_URL || !env.SUPABASE_KEY) return json({ ok: false, error: "unconfigured" });
  const s = (v, n) => (v == null ? null : String(v).slice(0, n));
  try {
    const r = await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/website_chat_log`, {
      method: "POST",
      headers: {
        apikey: env.SUPABASE_KEY,
        authorization: `Bearer ${env.SUPABASE_KEY}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        p_token: b.token,
        p_name: s(b.name, 200),
        p_phone: s(b.phone, 40),
        p_email: s(b.email, 200),
        p_project: s(b.project, 500),
        p_messages: cleanMessages(b.messages),
      }),
    });
    return json({ ok: r.ok });
  } catch (_) {
    return json({ ok: false, error: "network" });
  }
}
