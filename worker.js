const text = (value, status = 200) =>
  new Response(value, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });

const setupPage = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Prince Bot setup</title><style>body{font:18px system-ui;max-width:480px;margin:40px auto;padding:20px}input,button{box-sizing:border-box;width:100%;font:inherit;padding:12px;margin:8px 0}button{background:#232b49;color:white;border:0;border-radius:6px}</style><h1>Prince Bot 👑</h1><p>Enter your WEBHOOK_SECRET to connect the bot to Telegram.</p><form method="post"><label for="secret">Setup secret</label><input id="secret" name="secret" type="password" required autocomplete="off"><button type="submit">Connect Telegram</button></form></html>`;

async function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const encoder = new TextEncoder();
  const x = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(a)));
  const y = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(b)));
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

async function telegram(env, method, body) {
  const res = await fetch("https://api.telegram.org/bot" + env.TELEGRAM_TOKEN + "/" + method, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000)
  });
  const result = await res.json();
  if (!res.ok || !result.ok) throw new Error("Telegram request failed");
  return result;
}

async function answer(env, message) {
  const model = env.GEMINI_MODEL || "gemini-3.5-flash-lite";
  if (!/^[a-zA-Z0-9._-]+$/.test(model)) return "Invalid model configuration.";
  const res = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: "You are Prince Bot, a helpful AI assistant. Respond in the user's language. Never claim access to private data or tools you do not have." }] },
      contents: [{ role: "user", parts: [{ text: message.slice(0, 8000) }] }],
      generationConfig: { maxOutputTokens: 1400 }
    }),
    signal: AbortSignal.timeout(20000)
  });
  if (res.status === 429) return "تم الوصول إلى حد الاستخدام مؤقتًا. حاول لاحقًا.";
  if (!res.ok) return "خدمة الذكاء الاصطناعي غير متاحة حاليًا. تحقق من مفتاح Gemini والنموذج والخطة المجانية.";
  const data = await res.json();
  return data.candidates?.[0]?.content?.parts?.filter(p => !p.thought).map(p => p.text || "").join("\n").trim() || "لم أتمكن من إنشاء رد. حاول مرة أخرى.";
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/" && request.method === "GET") return text("Prince Bot is running!");
    if (url.pathname === "/setup" && request.method === "GET") {
      return new Response(setupPage, { headers: {
        "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store",
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
        "Referrer-Policy": "no-referrer"
      } });
    }
    if (!env.TELEGRAM_TOKEN || !env.GEMINI_API_KEY || !/^[A-Za-z0-9_-]{24,256}$/.test(env.WEBHOOK_SECRET || "")) {
      return text("Missing or invalid deployment secrets.", 503);
    }
    if (url.pathname === "/setup" && request.method === "POST") {
      try {
        const form = await request.formData();
        if (!(await safeEqual(form.get("secret"), env.WEBHOOK_SECRET))) return text("Incorrect setup secret.", 403);
        if (url.protocol !== "https:") return text("HTTPS required.", 400);
        await telegram(env, "setWebhook", { url: url.origin + "/webhook", secret_token: env.WEBHOOK_SECRET, allowed_updates: ["message"] });
        return text("Success! Open Prince Bot in Telegram and send /start.");
      } catch {
        return text("Could not connect Telegram. Check your bot token and try again.", 502);
      }
    }
    if (url.pathname !== "/webhook" || request.method !== "POST") return text("Not found", 404);
    if (!(await safeEqual(request.headers.get("X-Telegram-Bot-Api-Secret-Token"), env.WEBHOOK_SECRET))) return text("Forbidden", 403);
    let update;
    try { update = await request.json(); } catch { return text("Invalid JSON", 400); }
    const message = update.message;
    const chatId = message?.chat?.id;
    const input = message?.text?.trim();
    if (!chatId || !input || message.chat.type !== "private") return text("OK");
    if (input === "/id") {
      ctx.waitUntil(telegram(env, "sendMessage", { chat_id: chatId, text: String(chatId) }).catch(() => {}));
      return text("OK");
    }
    if (env.ALLOWED_CHAT_ID && String(chatId) !== String(env.ALLOWED_CHAT_ID)) return text("OK");
    ctx.waitUntil((async () => {
      let reply;
      try {
        reply = input === "/start" ? "أهلاً بك 👑 أنا Prince Bot! اسألني أي سؤال." : await answer(env, input);
      } catch { reply = "الخدمة غير متاحة مؤقتًا. حاول مرة أخرى."; }
      await telegram(env, "sendMessage", { chat_id: chatId, text: reply.slice(0, 4000) }).catch(() => {});
    })());
    return text("OK");
  }
};
