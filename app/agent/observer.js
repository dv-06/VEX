const { controlMap } = require("../controls/map");

class AgentObserver {
  constructor({
    captureFrame,
    cropWindowFromControls = null,
    readAccessibility,
    readOcr,
    inference = null,
    getModel = () => "",
    getBounds = () => ({ x: 0, y: 0, width: 1470, height: 956 }),
    getFrontmostApp = async () => "",
  }) {
    this.captureFrame = captureFrame;
    this.cropWindowFromControls = cropWindowFromControls;
    this.readAccessibility = readAccessibility;
    this.readOcr = readOcr;
    this.inference = inference;
    this.getModel = getModel;
    this.getBounds = getBounds;
    this.getFrontmostApp = getFrontmostApp;
  }

  async observe({
    needVision = false,
    needOcr = false,
    query = "",
    reason = "",
    signal,
  } = {}) {
    signal?.throwIfAborted?.();
    const frontmostApp = await this.getFrontmostApp().catch(() => "");
    const rawSnapshot = await this.readAccessibility({ signal }).catch(
      () => null,
    );
    const bounds = this.getBounds();
    const controls =
      rawSnapshot && bounds ? controlMap(rawSnapshot, bounds) : [];

    const result = {
      frontmostApp,
      axWindowId: rawSnapshot?.window || "",
      axControlCount: controls.length,
      axControls: controls.map((c) => ({
        role: c.role,
        name: c.name,
        x: c.x,
        y: c.y,
      })),
      screenCaptured: false,
      ocrText: "",
      visionSummary: "",
      captchaDetected: false,
      verified: false,
      uncertain: false,
    };

    if (!needVision && !needOcr && controls.length > 0) {
      if (query) {
        const hit = controls.find((c) =>
          c.name.toLowerCase().includes(query.toLowerCase()),
        );
        result.verified = Boolean(hit);
      } else {
        result.verified = true;
      }
      return result;
    }

    // Capture screen if visual confirmation/OCR needed or if AX tree is empty/incomplete
    let frame = null;
    if (needVision || needOcr || controls.length === 0) {
      frame = await this.captureFrame().catch(() => null);
      signal?.throwIfAborted?.();
      result.screenCaptured = Boolean(
        frame && typeof frame === "string" && frame.includes(","),
      );
    }

    let inspectionFrame = frame;
    if (
      result.screenCaptured &&
      this.cropWindowFromControls &&
      Array.isArray(rawSnapshot?.controls) &&
      rawSnapshot.controls.length >= 4 &&
      /calculator/i.test(frontmostApp || reason)
    ) {
      const cropped = await this.cropWindowFromControls(
        frame,
        rawSnapshot.controls,
      ).catch(() => null);
      if (cropped && cropped.includes(",")) {
        inspectionFrame = cropped;
        result.ocrCropped = true;
      }
    }

    if (result.screenCaptured && this.readOcr) {
      const ocr = await this.readOcr(inspectionFrame, signal, {
        mode: "document",
      }).catch(() => null);
      const words = Array.isArray(ocr?.words) ? ocr.words : [];
      result.ocrWords = words;
      result.ocrFrameSize = ocr
        ? { width: ocr.width, height: ocr.height }
        : null;
      result.ocrText = words
        .map((w) => w.text)
        .filter((t) => typeof t === "string" && t.trim())
        .join(" ")
        .slice(0, 2400);

      if (
        /\b(?:verify you are human|confirm you are human|i'm not a robot|i am not a robot|complete the captcha|solve the captcha|cloudflare\b.*?\b(?:checking|security|ray id|challenge)|turnstile)\b/i.test(
          result.ocrText,
        )
      ) {
        result.captchaDetected = true;
      }
    }

    if (result.screenCaptured && needVision && this.inference) {
      const model = this.getModel();
      if (model) {
        const b64 = inspectionFrame.split(",")[1];
        const prompt = [
          "Describe strictly what is visibly shown on this desktop screenshot for this verification step.",
          reason ? `Verification goal: ${reason}` : "",
          query ? `Look specifically for: ${query}` : "",
          result.ocrText
            ? `Visible OCR text snippet (may be partial): ${result.ocrText.slice(0, 700)}`
            : "",
          "State exact visible numbers, page headings, search results, errors, or prompts. Never guess unseen items. Describe only what is actually visible on screen.",
        ]
          .filter(Boolean)
          .join("\n");

        try {
          const vlm = await this.inference.generate({
            model,
            prompt,
            images: [b64],
            requireVision: true,
            maxTokens: 320,
            signal,
          });
          result.visionSummary = vlm.text.trim();
          const hasNegatedBotText =
            /\b(?:no|not|without|none)\s+(?:a\s+)?(?:captcha|robot|turnstile|cloudflare)/i.test(
              result.visionSummary,
            );
          if (
            !hasNegatedBotText &&
            /\b(?:verify you are human|confirm you are human|i'm not a robot|complete the captcha|solve the captcha|cloudflare\b.*?\b(?:checking|security|challenge)|blocked by.*?captcha)\b/i.test(
              result.visionSummary,
            )
          ) {
            result.captchaDetected = true;
          }
        } catch (err) {
          result.visionError = err.message;
        }
      }
    }

    if (result.visionSummary || result.ocrText || controls.length > 0) {
      result.verified = true;
    } else {
      result.uncertain = true;
    }

    return result;
  }
}

module.exports = { AgentObserver };
