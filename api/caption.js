import Anthropic from "@anthropic-ai/sdk";
import { timingSafeEqual, createHash } from "node:crypto";

// Env vars set in Vercel project settings (never in code):
//   ANTHROPIC_API_KEY  - Anthropic API key
//   APP_PASSCODE       - code clients type to use the app
const client = new Anthropic();

const MAX_IMAGES = 4;
const MAX_PROMPT = 8000;
const MAX_IMAGE_B64 = 1_500_000; // ~1.1 MB per frame

function passcodeOk(given) {
  const want = process.env.APP_PASSCODE || "";
  if (!want || typeof given !== "string") return false;
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(want).digest();
  return timingSafeEqual(a, b);
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }
  if (!passcodeOk(req.headers["x-passcode"])) {
    return res.status(401).json({ error: "Wrong passcode" });
  }

  const body = req.body || {};
  if (body.check) return res.status(200).json({ ok: true });

  const { prompt, images } = body;
  if (typeof prompt !== "string" || !prompt || prompt.length > MAX_PROMPT) {
    return res.status(400).json({ error: "Missing or too-long prompt" });
  }
  if (!Array.isArray(images) || images.length < 1 || images.length > MAX_IMAGES ||
      images.some((d) => typeof d !== "string" || d.length > MAX_IMAGE_B64)) {
    return res.status(400).json({ error: "Send 1 to 4 JPEG images" });
  }

  try {
    const response = await client.beta.messages.create({
      model: "claude-opus-5-5",
      max_tokens: 16000,
      output_config: { effort: "low" },
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      messages: [
        {
          role: "user",
          content: [
            ...images.map((data) => ({
              type: "image",
              source: { type: "base64", media_type: "image/jpeg", data },
            })),
            { type: "text", text: prompt },
          ],
        },
      ],
    });

    if (response.stop_reason === "refusal") {
      return res.status(422).json({ error: "Claude could not write captions for this one. Try another photo." });
    }
    const text = response.content
      .filter((b) => b.type === "text")
      .map((b) => b.text)
      .join("");
    return res.status(200).json({ text });
  } catch (error) {
    if (error instanceof Anthropic.RateLimitError) {
      return res.status(429).json({ error: "Too many requests right now. Wait a minute and try again." });
    }
    if (error instanceof Anthropic.AuthenticationError) {
      console.error("Anthropic auth failed: check ANTHROPIC_API_KEY");
      return res.status(500).json({ error: "The app's Claude key is not set up correctly." });
    }
    if (error instanceof Anthropic.APIError) {
      console.error(`Anthropic API error ${error.status}:`, error.message);
      return res.status(502).json({ error: "Claude had a problem. Try again." });
    }
    console.error(error);
    return res.status(500).json({ error: "Something went wrong. Try again." });
  }
}
