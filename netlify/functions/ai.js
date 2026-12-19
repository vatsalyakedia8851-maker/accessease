const MODELS = [process.env.GEMINI_MODEL, "gemini-2.5-flash", "gemini-2.5-flash-lite"].filter(Boolean);
const SYSTEM = {
  simplify: (lang, level) =>
    `You help blind and low-vision Grade 11-12 students study. Rewrite the student's text so it is easy to understand when HEARD (not read). Reading level: ${level}. Output language: ${lang}. Rules: short sentences; define technical terms once in plain words; never use bullets, tables, symbols or "as shown above"; spell out formulas in words (e.g. "x squared plus 2"); keep every fact correct and do not add new facts; end with one line starting "Key idea:". Return only the rewritten text.`,
  describe: (lang, subject) =>
    `You describe images for a blind Grade 11-12 student studying ${subject}. Output language: ${lang}. First line: what kind of image this is (diagram, graph, map, photo, table, equation). Then describe in a logical order (left to right or top to bottom): labels, axes, units, values, arrows, relationships, and what the image teaches. Read out ALL visible text exactly. Never guess: if something is unclear or unreadable, say "unclear". Plain sentences only, no bullets or markdown. End with one line starting "Key idea:". Return only the description.`
};

const json = (statusCode, body) => ({ statusCode, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return json(405, { error: "Use POST." });
  if (!process.env.GEMINI_API_KEY) return json(500, { error: "Server is not configured (missing API key)." });
  let b;
  try { b = JSON.parse(event.body || "{}"); } catch { return json(400, { error: "Bad request." }); }

  const lang = b.lang === "Hindi" ? "Hindi" : "English";
  const parts = [];
  let system;
  if (b.task === "simplify") {
    const text = String(b.text || "").trim();
    if (text.length < 20) return json(400, { error: "Please paste at least a sentence or two." });
    if (text.length > 6000) return json(400, { error: "Text is too long. Please send up to 6000 characters at a time." });
    const level = ["simple", "standard", "detailed"].includes(b.level) ? b.level : "simple";
    system = SYSTEM.simplify(lang, level === "simple" ? "Grade 8, very plain" : level === "standard" ? "Grade 10" : "Grade 12, keep full detail");
    parts.push({ text });
  } else if (b.task === "describe") {
    const ok = ["image/jpeg", "image/png", "image/webp", "image/gif"];
    if (!ok.includes(b.mediaType) || typeof b.image !== "string" || b.image.length < 100) return json(400, { error: "Please upload a valid image (JPG, PNG, WebP)." });
    if (b.image.length > 4500000) return json(400, { error: "Image is too large." });
    const subject = ["Science", "Mathematics", "Geography", "Economics", "General"].includes(b.subject) ? b.subject : "General";
    system = SYSTEM.describe(lang, subject);
    parts.push({ inline_data: { mime_type: b.mediaType, data: b.image } });
    parts.push({ text: "Describe this image for the student." });
  } else return json(400, { error: "Unknown task." });

  const body = JSON.stringify({
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: "user", parts }],
    generationConfig: { maxOutputTokens: 2048 }
  });

  let lastStatus = 0;
  for (const model of MODELS) {
    try {
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: "POST",
        headers: { "x-goog-api-key": process.env.GEMINI_API_KEY, "content-type": "application/json" },
        body
      });
      lastStatus = r.status;
      if (r.status === 404 || r.status === 400) continue;
      if (!r.ok) break;
      const data = await r.json();
      const out = ((data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts) || [])
        .map(p => p.text || "").join("\n").trim();
      if (!out) return json(502, { error: "The AI returned nothing. Please try again." });
      return json(200, { text: out });
    } catch (e) { lastStatus = 0; }
  }
  if (lastStatus === 429) return json(429, { error: "Too many requests right now. Please wait a minute and try again." });
  return json(502, { error: "The AI service is busy. Please try again in a moment." });
};
