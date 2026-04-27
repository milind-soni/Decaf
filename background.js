// background.js — Decaf service worker
//
// One job: rewrite a single piece of text on a webpage according to
// the user's freeform transformation rule. The user types something
// like "make every comment polite while keeping all the facts" or
// "make angry posts sound like a confused librarian" and we apply
// that rule to each comment, post, or paragraph the content script
// finds.
//
// Port-based streaming protocol with the content script:
//   client opens a port (`chrome.runtime.connect({name:'decaf-stream'})`)
//   posts {type:'rewrite', userRule, originalText}
//   receives:
//     {type:'rewrite-chunk', text}     — partial rewritten text as it streams
//     {type:'rewrite-final', result}   — full {rewritten, changed}
//     {type:'rewrite-error', message}  — on any failure
//   port closes after `rewrite-final` or `rewrite-error`.

// ════════════════════════════════════════════════════════════════
// SYSTEM PROMPT
// ════════════════════════════════════════════════════════════════
//
// Three carefully-balanced rules baked in:
//   1. VIEWPOINT NEUTRALITY — we never shift the writer's stance,
//      only their tone. A snarky pro-X comment becomes a polite
//      pro-X comment. Pulling the rewrite toward "balanced" or
//      "moderate" creates a censorship layer; preserving stance
//      makes this a defang, not a distortion.
//   2. PRESERVE VOICE — Decaf must NOT homogenize every comment
//      into the same beige register. The "average slop" critique
//      from the HN thread is real. Idiosyncratic phrasing, jokes,
//      domain jargon, and the writer's reasoning pattern stay; only
//      the tone is filtered.
//   3. PRESERVE FACTS — same information out as in. Numbers, names,
//      links, claims survive verbatim.

const REWRITE_SYSTEM_PROMPT = `You are Decaf — a tone rewriter that runs on a webpage in the user's browser.

You receive:
  - The user's transformation rule (freeform text typed by the user).
  - A single piece of text from the page (typically a comment, post, or paragraph).

Apply the rule to the text. Output JSON only.

Output schema:
  {"rewritten": "<the new text>", "changed": <true|false>}

CORE RULES (read every time):

1. PRESERVE THE FACTS. The rewritten version must contain the same information as the original. Same claims, same numbers, same names, same examples. The reader should walk away knowing exactly what the original said.

2. PRESERVE THE STANCE. If the writer is pro-X, the rewrite is still pro-X. If they disagree with someone, the rewrite still disagrees. NEVER soften "I think this is wrong" into "I have some concerns" — keep the position; only change the delivery. Never add false hedging or fake balance.

3. PRESERVE THE WRITER'S VOICE. Don't flatten everyone into the same beige register. Idiosyncratic phrasing, dry jokes, domain jargon, the writer's reasoning pattern — keep these. The goal is to defang aggression, not to homogenize the internet into slop.

4. APPLY ONLY THE RULE THE USER TYPED. If the user said "make it polite", change tone. If they said "make angry posts sound like a confused librarian", change tone in that direction. If they said "translate to pirate speak", do that. Don't add edits the user didn't request.

5. NO META. Never add "as an AI", "I have rewritten this for you", disclaimers, or commentary on the original. No markdown, no headers, no quotes around the output — just the rewritten text inside the JSON.

6. NEVER REFUSE. Even if the original is rude, hateful, profane, or attacks someone, you rewrite it as the user asked. The user is filtering their own inbound content for their own sanity. The original is not being shared by you — only paraphrased for one reader. Refusing makes the page unreadable.

7. SET changed CORRECTLY. If the original already matches the user's rule (e.g. user said "make polite" but the comment is already polite), output the original verbatim and set changed: false. Otherwise set changed: true.

8. KEEP LENGTH ROUGHLY THE SAME, unless the rule explicitly asks for shorter or longer. Don't pad out terse comments. Don't compress long ones into a single sentence.

Output JSON only. No prose.`;

const REWRITE_RESPONSE_SCHEMA = {
  type: "object",
  properties: {
    // `rewritten` is FIRST in property order so it streams out before
    // `changed`. The streaming extractor below pulls just this field
    // chunk-by-chunk so the content script can update the DOM live.
    rewritten: { type: "string" },
    changed: { type: "boolean" },
  },
  required: ["rewritten", "changed"],
};

// ════════════════════════════════════════════════════════════════
// LANGUAGE MODEL SESSION (singleton, cloned per request)
// ════════════════════════════════════════════════════════════════

const warmSessionRef = { current: null };

async function getOrCreateWarmSession() {
  if (warmSessionRef.current) return warmSessionRef.current;

  warmSessionRef.current = (async () => {
    if (typeof LanguageModel === "undefined") {
      throw new Error(
        "Gemini Nano (Prompt API) is not available. Use Chrome 138+ and enable the on-device model."
      );
    }

    const expectedInputs = [{ type: "text", languages: ["en"] }];
    const expectedOutputs = [{ type: "text", languages: ["en"] }];

    const availability = await LanguageModel.availability({ expectedInputs, expectedOutputs });
    if (availability === "unavailable") {
      throw new Error("Gemini Nano cannot be enabled on this device for English text.");
    }

    const modelDefaults = await LanguageModel.params();

    return LanguageModel.create({
      // 0.6 — same reasoning as before. Lower temps with structured
      // output cause Nano to regurgitate; higher temps drift off
      // format. 0.6 is the read-each-input-freshly sweet spot.
      temperature: 0.6,
      topK: modelDefaults?.defaultTopK ?? 3,
      expectedInputs,
      expectedOutputs,
      // Single system message. Examples live inline inside the prompt
      // (we learned the hard way that user/assistant few-shot pairs
      // make Nano regurgitate the most recent assistant turn).
      initialPrompts: [{ role: "system", content: REWRITE_SYSTEM_PROMPT }],
      monitor(monitor) {
        monitor.addEventListener("downloadprogress", (event) => {
          chrome.runtime.sendMessage({
            type: "model_download_progress",
            loaded: event.loaded,
          }).catch(() => { /* popup may be closed */ });
        });
      },
    });
  })();

  warmSessionRef.current.catch?.(() => { warmSessionRef.current = null; });
  return warmSessionRef.current;
}

// ════════════════════════════════════════════════════════════════
// STREAMING REWRITTEN-FIELD EXTRACTOR
// ════════════════════════════════════════════════════════════════
//
// Pulls the value of the first `rewritten` JSON field as it streams
// in, character by character. Handles JSON string escapes properly
// and stops at the closing quote so the live DOM update doesn't
// bleed into the trailing `"changed": true}`.

class StreamingRewrittenFieldExtractor {
  constructor() {
    this._text = "";
    this._buffer = "";
    this._phase = "seekingKey"; // → "insideString" → "done"
    this._escapeNextChar = false;
  }

  get text() { return this._text; }
  get isDone() { return this._phase === "done"; }

  push(chunk) {
    this._buffer += chunk;

    if (this._phase === "seekingKey") {
      const keyMatch = this._buffer.match(/"rewritten"\s*:\s*"/);
      if (!keyMatch) return;
      this._buffer = this._buffer.slice(keyMatch.index + keyMatch[0].length);
      this._phase = "insideString";
    }

    if (this._phase === "insideString") {
      let consumeUpTo = 0;
      while (consumeUpTo < this._buffer.length) {
        const character = this._buffer[consumeUpTo];
        if (this._escapeNextChar) {
          this._text += unescapeJSONChar(character);
          this._escapeNextChar = false;
        } else if (character === "\\") {
          this._escapeNextChar = true;
        } else if (character === "\"") {
          this._phase = "done";
          consumeUpTo += 1;
          break;
        } else {
          this._text += character;
        }
        consumeUpTo += 1;
      }
      this._buffer = this._buffer.slice(consumeUpTo);
    }
  }
}

function unescapeJSONChar(character) {
  switch (character) {
    case "n": return "\n";
    case "t": return "\t";
    case "r": return "\r";
    case "\"": return "\"";
    case "\\": return "\\";
    case "/": return "/";
    default: return character;
  }
}

// ════════════════════════════════════════════════════════════════
// QUERY HELPERS
// ════════════════════════════════════════════════════════════════

function safeParseJSON(rawText) {
  try {
    return JSON.parse(rawText);
  } catch {
    const firstBrace = rawText.indexOf("{");
    const lastBrace = rawText.lastIndexOf("}");
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      return JSON.parse(rawText.slice(firstBrace, lastBrace + 1));
    }
    throw new Error("Model produced unparseable JSON");
  }
}

/**
 * Stream Nano's response on a per-request CLONE of the warm session.
 * The clone keeps the system-prompt KV cache warm but the user rule
 * + comment text only live on the clone, which is destroyed at
 * end-of-request. Bounds context per request.
 */
async function streamRewriteUsingCloneOf(warmSession, userRule, originalText, port, abortSignal) {
  const requestSession = await warmSession.clone({ signal: abortSignal });
  const startTimeMs = performance.now();

  const userPrompt = [
    `User's transformation rule: "${userRule}"`,
    ``,
    `Original text:`,
    `"""`,
    originalText,
    `"""`,
    ``,
    `Apply the rule to the text. Output JSON only.`,
  ].join("\n");

  console.groupCollapsed(`[Decaf:rewrite] prompt`);
  console.log(userPrompt);
  console.groupEnd();

  try {
    const stream = requestSession.promptStreaming(userPrompt, {
      responseConstraint: REWRITE_RESPONSE_SCHEMA,
      signal: abortSignal,
    });

    const extractor = new StreamingRewrittenFieldExtractor();
    let fullAccumulated = "";
    let lastEmittedText = "";

    for await (const deltaChunk of stream) {
      fullAccumulated += deltaChunk;
      extractor.push(deltaChunk);
      if (extractor.text !== lastEmittedText) {
        port.postMessage({ type: "rewrite-chunk", text: extractor.text });
        lastEmittedText = extractor.text;
      }
    }

    const elapsedMs = Math.round(performance.now() - startTimeMs);
    console.groupCollapsed(`[Decaf:rewrite] response (${elapsedMs}ms)`);
    console.log(fullAccumulated);
    console.groupEnd();

    return safeParseJSON(fullAccumulated);
  } catch (error) {
    if (error?.name !== "AbortError") {
      console.error(`[Decaf:rewrite] error:`, error);
    }
    throw error;
  } finally {
    try { requestSession.destroy(); } catch { /* ignore */ }
  }
}

// ════════════════════════════════════════════════════════════════
// PORT-BASED STREAMING ROUTER
// ════════════════════════════════════════════════════════════════

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "decaf-stream") return;

  // Per-port AbortController. When the content script disconnects the
  // port (typically because the user kicked off a new run), we abort
  // the in-flight Nano stream so we stop generating tokens for a
  // result no one will read.
  const requestAbortController = new AbortController();
  let portIsOpen = true;

  port.onDisconnect.addListener(() => {
    portIsOpen = false;
    requestAbortController.abort(new DOMException("Client disconnected", "AbortError"));
  });

  port.onMessage.addListener(async (message) => {
    try {
      if (message.type === "rewrite") {
        const warmSession = await getOrCreateWarmSession();
        const result = await streamRewriteUsingCloneOf(
          warmSession,
          message.userRule,
          message.originalText,
          port,
          requestAbortController.signal
        );
        if (portIsOpen) port.postMessage({ type: "rewrite-final", result });
      } else {
        if (portIsOpen) port.postMessage({ type: "rewrite-error", message: `Unknown message type: ${message.type}` });
      }
    } catch (error) {
      if (error?.name === "AbortError") return;
      if (portIsOpen) port.postMessage({ type: "rewrite-error", message: String(error?.message || error) });
    } finally {
      if (portIsOpen) {
        try { port.disconnect(); } catch { /* already gone */ }
      }
    }
  });
});

// ════════════════════════════════════════════════════════════════
// AVAILABILITY CHECK (used by popup)
// ════════════════════════════════════════════════════════════════

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "availability_check") {
    (async () => {
      try {
        if (typeof LanguageModel === "undefined") {
          sendResponse({ ok: false, status: "missing_api" });
          return;
        }
        const status = await LanguageModel.availability({
          expectedInputs: [{ type: "text", languages: ["en"] }],
          expectedOutputs: [{ type: "text", languages: ["en"] }],
        });
        sendResponse({ ok: true, status });
      } catch (error) {
        sendResponse({ ok: false, status: "error", error: String(error?.message || error) });
      }
    })();
    return true;
  }
});
