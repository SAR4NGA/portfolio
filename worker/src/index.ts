interface Env {
  GEMINI_API_KEY?: string;
  OPENROUTER_API_KEY?: string;
  GEMINI_MODEL?: string;
  OPENROUTER_MODEL?: string;
  ALLOWED_ORIGINS?: string;
}

type Role = "user" | "assistant";

interface ChatMessage {
  role: Role;
  content: string;
}

interface ChatRequest {
  provider: "gemini" | "openrouter";
  messages: ChatMessage[];
  systemPrompt: string;
}

const DEFAULT_GEMINI_MODEL = "gemini-3.6-flash";
const DEFAULT_OPENROUTER_MODEL = "nvidia/nemotron-3.5-lightning:free";
const MAX_MESSAGES = 24;
const MAX_MESSAGE_CHARS = 8000;
const MAX_SYSTEM_PROMPT_CHARS = 60_000;
const MAX_BODY_BYTES = 200_000;
const UPSTREAM_TIMEOUT_MS = 45_000;

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const origin = request.headers.get("Origin");
    const allowedOrigin = resolveAllowedOrigin(origin, env);

    if (request.method === "OPTIONS") {
      if (!allowedOrigin) return new Response("Forbidden origin", { status: 403 });
      return new Response(null, { status: 204, headers: corsHeaders(allowedOrigin) });
    }

    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/health") {
      return json({ ok: true }, 200, allowedOrigin);
    }

    if (request.method !== "POST" || url.pathname !== "/chat") {
      return json({ error: "Not found" }, 404, allowedOrigin);
    }

    if (!allowedOrigin) {
      return json({ error: "Forbidden origin" }, 403, null);
    }

    const contentLength = Number(request.headers.get("content-length") || "0");
    if (contentLength > MAX_BODY_BYTES) {
      return json({ error: "Request too large" }, 413, allowedOrigin);
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return json({ error: "Invalid JSON body" }, 400, allowedOrigin);
    }

    const parsed = parseChatRequest(body);
    if (!parsed.ok) {
      return json({ error: parsed.error }, 400, allowedOrigin);
    }

    try {
      const text =
        parsed.data.provider === "gemini"
          ? await callGemini(parsed.data, env)
          : await callOpenRouter(parsed.data, env);

      return json({ text }, 200, allowedOrigin);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Upstream request failed";
      const status = /not configured/i.test(message) ? 503 : 502;
      return json({ error: message }, status, allowedOrigin);
    }
  },
};

function parseChatRequest(body: unknown): { ok: true; data: ChatRequest } | { ok: false; error: string } {
  if (!body || typeof body !== "object") return { ok: false, error: "Invalid request body" };
  const record = body as Record<string, unknown>;

  const provider = record.provider;
  if (provider !== "gemini" && provider !== "openrouter") {
    return { ok: false, error: "Invalid provider" };
  }

  const systemPrompt = record.systemPrompt;
  if (typeof systemPrompt !== "string" || systemPrompt.length === 0 || systemPrompt.length > MAX_SYSTEM_PROMPT_CHARS) {
    return { ok: false, error: "Invalid systemPrompt" };
  }

  const messages = record.messages;
  if (!Array.isArray(messages) || messages.length === 0 || messages.length > MAX_MESSAGES) {
    return { ok: false, error: "Invalid messages" };
  }

  const normalized: ChatMessage[] = [];
  for (const item of messages) {
    if (!item || typeof item !== "object") return { ok: false, error: "Invalid message" };
    const msg = item as Record<string, unknown>;
    if (msg.role !== "user" && msg.role !== "assistant") {
      return { ok: false, error: "Invalid message role" };
    }
    if (typeof msg.content !== "string") {
      return { ok: false, error: "Invalid message content" };
    }
    const content = msg.content.trim();
    if (!content || content.length > MAX_MESSAGE_CHARS) {
      return { ok: false, error: "Invalid message content" };
    }
    normalized.push({ role: msg.role, content });
  }

  const last = normalized[normalized.length - 1];
  if (!last || last.role !== "user") {
    return { ok: false, error: "Last message must be from user" };
  }

  return { ok: true, data: { provider, messages: normalized, systemPrompt } };
}

async function callGemini(request: ChatRequest, env: Env): Promise<string> {
  const apiKey = env.GEMINI_API_KEY;
  if (!apiKey) throw new Error("Gemini is not configured");

  const model = env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL;
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const contents = request.messages.map((message) => ({
    role: message.role === "assistant" ? "model" : "user",
    parts: [{ text: message.content }],
  }));

  const response = await fetchWithTimeout(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: request.systemPrompt }] },
      contents,
      generationConfig: {
        temperature: 0.7,
        maxOutputTokens: 2048,
        topP: 0.9,
        thinkingConfig: { thinkingBudget: 0 },
      },
    }),
  });

  if (!response.ok) {
    throw new Error(await providerError(response, "Gemini"));
  }

  const data = (await response.json()) as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string; thought?: boolean }> };
      finishReason?: string;
    }>;
  };

  const candidate = data.candidates?.[0];
  const text = (candidate?.content?.parts ?? [])
    .filter((part) => !part.thought && typeof part.text === "string")
    .map((part) => part.text)
    .join("")
    .trim();

  if (!text) {
    throw new Error(`Gemini: empty response${candidate?.finishReason ? ` (${candidate.finishReason})` : ""}`);
  }
  return text;
}

async function callOpenRouter(request: ChatRequest, env: Env): Promise<string> {
  const apiKey = env.OPENROUTER_API_KEY;
  if (!apiKey) throw new Error("OpenRouter is not configured");

  const model = env.OPENROUTER_MODEL || DEFAULT_OPENROUTER_MODEL;
  const messages = [
    { role: "system", content: request.systemPrompt },
    ...request.messages.map((message) => ({ role: message.role, content: message.content })),
  ];

  const response = await fetchWithTimeout("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
      "HTTP-Referer": "https://pasindusaranga.me",
      "X-Title": "Pasindu Portfolio Chatbot",
    },
    body: JSON.stringify({
      model,
      messages,
      temperature: 0.7,
      max_tokens: 4096,
      reasoning: { max_tokens: 128 },
    }),
  });

  if (!response.ok) {
    throw new Error(await providerError(response, "OpenRouter"));
  }

  const data = (await response.json()) as {
    choices?: Array<{
      message?: { content?: string };
      finish_reason?: string;
    }>;
  };

  const choice = data.choices?.[0];
  const text = choice?.message?.content?.trim();
  if (!text) {
    throw new Error(`OpenRouter: empty response${choice?.finish_reason ? ` (${choice.finish_reason})` : ""}`);
  }
  return text;
}

async function fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function providerError(response: Response, label: string): Promise<string> {
  const body = await response.text().catch(() => "");
  const safeBody = body.slice(0, 200).replace(/\s+/g, " ").trim();
  return `${label} ${response.status}${safeBody ? `: ${safeBody}` : ""}`;
}

function resolveAllowedOrigin(origin: string | null, env: Env): string | null {
  if (!origin) return null;
  const allowed = (env.ALLOWED_ORIGINS || "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);

  if (allowed.includes(origin)) return origin;

  // Allow localhost/127.0.0.1 on any port for local dev convenience.
  try {
    const url = new URL(origin);
    if (url.hostname === "localhost" || url.hostname === "127.0.0.1") {
      return origin;
    }
  } catch {
    // ignore invalid origin
  }

  return null;
}

function corsHeaders(origin: string): HeadersInit {
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "POST, OPTIONS, GET",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

function json(data: unknown, status: number, origin: string | null): Response {
  const headers: HeadersInit = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  };
  if (origin) {
    Object.assign(headers, corsHeaders(origin));
  }
  return new Response(JSON.stringify(data), { status, headers });
}
