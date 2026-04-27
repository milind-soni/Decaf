# ☕ Decaf

> Take the boil out of comment threads.

Decaf is a Chrome extension that runs on [**Gemini Nano in your browser via Chrome's Prompt API**](https://developer.chrome.com/docs/ai/prompt-api) and rewrites webpages live to whatever tone you ask for. No API keys. No backend. No request leaves your machine.

You open Hacker News. You click the floating cup. You type "make every comment polite while keeping the facts." Decaf streams the rewrite into each comment, one at a time, like watching the internet learn manners in real time.

```
Original: "this is the dumbest take I've read all year, OP clearly hasn't read X"
   →   "I disagree with this — I think it overlooks X."
```

You can also do other things, of course.

```
"make angry posts sound like a confused librarian"
   →   "Hmm. I... I'm not sure I follow. Did you mean to file this under...?"

"just give me the actual point in one sentence"
   →   "Author argues X is bad because Y."

"translate everything into pirate speak"
   →   "Aye, this be the most foolish notion I've laid eyes on this season..."
```

Click the **↺** at the end of any rewritten block to see the original. Decaf is filtration, not censorship.

## What it preserves, what it changes

The system prompt has three non-negotiables:

| Preserved | Changed |
|---|---|
| ✅ Facts (numbers, names, claims, examples) | ✏️ Tone |
| ✅ Stance (pro-X stays pro-X, dissent stays dissent) | ✏️ Style |
| ✅ Voice (jokes, jargon, idiosyncrasies) | ✏️ Aggression level |

A polite-pro-X comment is still pro-X. A dissent stays a dissent. We never soften "I think this is wrong" into "I have some concerns" — that would be a censorship layer, not a defang. The point is to remove venom, not to homogenize the internet into average slop.

## Where it works

- **Hacker News** — first-class. Front page titles + every comment.
- **Reddit** old + new — first-class. Listings + post bodies + comments.
- **News sites, blogs, anywhere with `<article>`** — generic adapter that finds prose-shaped paragraphs and headlines.

## Setup

This is a one-time setup. Roughly:

> **Update Chrome → flip two flags → download the model → load the extension.**

### 0. Hardware

Gemini Nano runs entirely on your machine, so it asks a lot of it:

- **Chrome 138 or later** (`chrome://settings/help` → updates auto-install).
- **~22 GB free disk** (the model + Chrome's headroom for two-copy updates).
- **4 GB VRAM** and **16 GB RAM**.
- **macOS 13+, Windows 10/11, Linux, or Chromebook Plus.** (No iOS / Android / Safari / Firefox — Chrome desktop only.)

### 1. Enable the two Chrome flags

These ship disabled on most stable builds. Decaf cannot enable them for you — they're protected `chrome://flags` toggles.

1. Open `chrome://flags/#optimization-guide-on-device-model` → set to **Enabled BypassPerfRequirement**.
2. Open `chrome://flags/#prompt-api-for-gemini-nano` → set to **Enabled**.
3. Click the **Relaunch** button at the bottom of the flags page.

### 2. Download Gemini Nano (~4 GB)

Two ways — Decaf can do this for you, or you can do it manually.

**Easy path:** install Decaf (next step), click the toolbar icon, click **Download Gemini Nano**. Watch the progress bar. Done.

**Manual path:** open `chrome://components`, find **"Optimization Guide On Device Model"**, click **"Check for update"**. The version will go from `0.0.0.0` to a real number when the download finishes.

If anything looks stuck, `chrome://on-device-internals` is the diagnostic page — it shows the current model status, version, and any errors.

### 3. Install Decaf

1. Clone this repo: `git clone https://github.com/milind-soni/Decaf.git`
2. Open `chrome://extensions`.
3. Toggle **Developer mode** (top right).
4. Click **Load unpacked** → pick the cloned `Decaf` folder.
5. Pin the Decaf icon to the toolbar (puzzle-piece menu → Decaf → pin).

### 4. Verify

Click the Decaf icon. If you see a green **"✓ Decaf is ready"**, you're done. If not, the popup tells you exactly what state Nano is in (`downloadable`, `downloading`, `unavailable`, etc.) plus a troubleshoot panel with these same steps.

### 5. Try it

Visit Hacker News. A floating coffee cup appears bottom-right. Click it → type "make every comment polite" → hit Enter. Watch.

## Use

1. Click the cup.
2. Type a transformation rule, or pick a suggested chip.
3. Hit Enter.
4. Watch.

## Why this exists

Half the energy on social media goes to flame wars with strangers who, for all you know, are bots optimized to ragebait you into engagement. The HN thread that inspired this had a great line:

> *I want the option to engage with the substance of new developments in the world, technology, etc. without the drama.*

Decaf is one answer: keep the substance, defang the delivery, and put the original one click away.

## Limits

- **English-strong only.** Gemini Nano supports `en`, `es`, `ja` officially. Hindi and others aren't reliable yet.
- **Long screeds get bounded by Nano's context.** A 3000-word rant may get truncated.
- **First rewrite is slow.** Model warmup. Subsequent calls are sub-second.
- **Nano-quality rewrites.** It's a small model. A polite rewrite might land slightly stilted compared to Claude or Gemini Pro. But it's free, fast enough, and it never leaves your browser.

## File map

```
manifest.json     MV3 extension config
background.js     service worker — owns the warm Nano session, streams rewrites via Port
content.js        injected on every page — chat UI, site adapters, in-place rewriter
content.css       espresso/cream/caramel theme
popup.html/js     onboarding + capability check + Nano download trigger
icons/            16/48/128 px PNGs of the coffee cup
```

No build step. Edit a file, click reload on the extension card, refresh the tab.

## Architecture in one breath

`content.js` walks the DOM via a site adapter to find rewriteable blocks. For each block, it opens a streaming `chrome.runtime` port to `background.js`, which forks a per-request clone of the warm `LanguageModel` session, calls `promptStreaming` with a JSON-schema-constrained response, and pipes Nano's output character-by-character back over the port. `content.js` watches the partial `rewritten` field as it streams and replaces the live element's `textContent` chunk by chunk. Each block gets its original HTML stashed in a dataset attribute so the **↺** can put everything back, links and code blocks intact.

## License

MIT — do whatever. If you ship something fun based on it, let me know.
