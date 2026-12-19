const KEY = () => process.env.OPENROUTER_API_KEY || process.env.GEMINI_API_KEY;
const SYSTEM = {
  simplify: (lang, level) =>
    `You help blind and low-vision Grade 11-12 students study. Rewrite the student's text so it is easy to understand when HEARD (not read). Reading level: ${level}. Output language: ${lang}. Rules: short sentences; define technical terms once in plain words; never use bullets, tables, symbols or "as shown above"; spell out formulas in words (e.g. "x squared plus 2"); keep every fact correct and do not add new facts; end with one line starting "Key idea:". Return only the rewritten text.`,
  describe: (lang, subject) =>
    `You describe images for a blind Grade 11-12 student studying ${subject}. Output language: ${lang}. First line: what kind of image this is (diagram, graph, map, photo, table, equation). Then describe in a logical order (left to right or top to bottom): labels, axes, units, values, arrows, relationships, and what the image teaches. Read out ALL visible text exactly. Never guess: if something is unclear or unreadable, say "unclear". Plain sentences only, no bullets or markdown. End with one line starting "Key idea:". Return only the description.`
};
const json = (statusCode, body) => ({ statusCode, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

async function timedFetch(url, opts, ms) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try { return await fetch(url, { ...opts, signal: ctl.signal }); } finally { clearTimeout(t); }
}

let cache = { t: 0, list: [] };
async function freeModels() {
  if (Date.now() - cache.t < 600000 && cache.list.length) return cache.list;
  try {
    const r = await timedFetch("https://openrouter.ai/api/v1/models", {}, 5000);
    const d = await r.json();
    cache = {
      t: Date.now(),
      list: (d.data || []).filter(m => m.pricing && Number(m.pricing.prompt) === 0 && Number(m.pricing.completion) === 0 && !/thinking|reason|r1/i.test(m.id))
        .map(m => ({ id: m.id, image: !!(m.architecture && (m.architecture.input_modalities || []).includes("image")) }))
    };
  } catch (e) { }
  return cache.list;
}

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return json(405, { error: "Use POST." });
  if (!KEY()) return json(500, { error: "Server is not configured (missing API key)." });
  let b;
  try { b = JSON.parse(event.body || "{}"); } catch { return json(400, { error: "Bad request." }); }

  const lang = b.lang === "Hindi" ? "Hindi" : "English";
  let system, userContent, needImage = false;
  if (b.task === "simplify") {
    const text = String(b.text || "").trim();
    if (text.length < 20) return json(400, { error: "Please paste at least a sentence or two." });
    if (text.length > 6000) return json(400, { error: "Text is too long. Please send up to 6000 characters at a time." });
    const level = ["simple", "standard", "detailed"].includes(b.level) ? b.level : "simple";
    system = SYSTEM.simplify(lang, level === "simple" ? "Grade 8, very plain" : level === "standard" ? "Grade 10" : "Grade 12, keep full detail");
    userContent = text;
  } else if (b.task === "describe") {
    const ok = ["image/jpeg", "image/png", "image/webp", "image/gif"];
    if (!ok.includes(b.mediaType) || typeof b.image !== "string" || b.image.length < 100) return json(400, { error: "Please upload a valid image (JPG, PNG, WebP)." });
    if (b.image.length > 3500000) return json(400, { error: "Image is too large." });
    const subject = ["Science", "Mathematics", "Geography", "Economics", "General"].includes(b.subject) ? b.subject : "General";
    system = SYSTEM.describe(lang, subject);
    needImage = true;
    userContent = [
      { type: "text", text: "Describe this image for the student." },
      { type: "image_url", image_url: { url: `data:${b.mediaType};base64,${b.image}` } }
    ];
  } else return json(400, { error: "Unknown task." });

  const free = await freeModels();
  const pool = free.filter(m => !needImage || m.image).map(m => m.id);
  const candidates = [process.env.OPENROUTER_MODEL, ...pool.slice(0, 3), "openrouter/free"].filter(Boolean);

  const start = Date.now();
  let lastStatus = "timeout";
  for (const model of candidates) {
    const left = 26000 - (Date.now() - start);
    if (left < 4000) break;
    try {
      const r = await timedFetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        headers: { Authorization: `Bearer ${KEY()}`, "content-type": "application/json", "X-Title": "AccessEase Study" },
        body: JSON.stringify({ model, max_tokens: 900, messages: [{ role: "system", content: system }, { role: "user", content: userContent }] })
      }, Math.min(12000, left - 1000));
      if (!r.ok) { lastStatus = r.status; if (r.status === 401 || r.status === 402) break; continue; }
      const data = await r.json();
      let out = (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || "";
      out = String(out).replace(/<think>[\s\S]*?<\/think>/g, "").trim();
      if (!out) { lastStatus = "empty"; continue; }
      return json(200, { text: out });
    } catch (e) { lastStatus = "timeout"; }
  }
  if (lastStatus === 429) return json(429, { error: "Free AI limit reached for now (code 429). Please wait a minute and try again." });
  if (lastStatus === 401) return json(502, { error: "The AI key was rejected (code 401)." });
  if (lastStatus === 402) return json(502, { error: "The AI account needs credit (code 402)." });
  return json(502, { error: `The free AI service is slow or busy (code ${lastStatus}). Please try again.` });
};
