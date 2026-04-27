# ☕ Decaf

> Take the boil out of comment threads.

Decaf is a Chrome extension that runs on **Gemini Nano in your browser** and rewrites webpages live to whatever tone you ask for. No API keys. No backend. No request leaves your machine.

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

You need **Chrome 138 or later**, plus enough machine to run Gemini Nano on-device:
- ~22 GB free disk
- 4 GB VRAM
- 16 GB RAM

Install the extension:

1. Clone this repo.
2. Open `chrome://extensions`.
3. Toggle **Developer mode** (top right).
4. Click **Load unpacked** → pick the `decaf` folder.
5. Click the Decaf icon in the toolbar. If Nano isn't downloaded, click **Download Gemini Nano**. It's ~4 GB, one time.
6. Visit Hacker News. A floating coffee cup appears bottom-right.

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
