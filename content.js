// content.js — Decaf, runs on every page (per manifest matches).
//
// Flow:
//   1. Inject a small floating chat (bottom-right of every page).
//   2. User types a transformation rule, e.g.
//        "make every comment polite while keeping the facts"
//        "make angry posts sound like a confused librarian"
//        "translate to pirate speak"
//   3. We find rewriteable text on the page (site adapter or generic
//      heuristic) and process each block one at a time.
//   4. For each block we open a streaming port to the background;
//      Gemini Nano emits the rewritten text chunk-by-chunk and we
//      replace the block's text live, character by character.
//   5. Each rewritten block gets a tiny ↺ badge. Click the badge to
//      restore the original verbatim — Decaf is filtration, not
//      censorship, so the original is always one click away.
//
// Goal of the rewrite (encoded in background.js's system prompt):
//   - PRESERVE FACTS, PRESERVE STANCE, PRESERVE VOICE.
//   - Only the tone/style changes, exactly per the user's rule.
//   - Never homogenize "internet slop" — a polite pro-X comment is
//     still pro-X, with the writer's idiosyncrasies intact.

(() => {
  if (window.__decafInjected) return;
  window.__decafInjected = true;

  const NAMESPACE = "decaf";

  // ────────────────────────────────────────────────────────────────
  // SITE ADAPTERS
  // ────────────────────────────────────────────────────────────────
  //
  // Each adapter knows where the comment-shaped text lives on a
  // specific site. The generic adapter is a heuristic fallback when
  // we don't have a hardcoded site adapter — it looks for elements
  // that contain enough prose to be worth rewriting.

  /**
   * Helper: filter elements that have already been processed in this
   * session. Each adapter calls this on whatever raw selector hits it
   * found so we don't re-rewrite a block on a second run.
   */
  function filterUnprocessed(elements) {
    return Array.from(elements).filter((el) => !el.dataset?.[`${NAMESPACE}State`]);
  }

  const SITE_ADAPTERS = {
    "news.ycombinator.com": {
      name: "Hacker News",
      findRewriteableElements() {
        const collected = [];
        // Story titles on the front page, /newest, /show, /ask, AND
        // the title at the top of every item page. We rewrite the
        // inner anchor's text — the href stays linkable.
        collected.push(...document.querySelectorAll(`.titleline > a:first-child`));
        // Ask HN / Show HN body on item pages.
        collected.push(...document.querySelectorAll(`.toptext`));
        // Comment bodies on item pages.
        collected.push(...document.querySelectorAll(`.commtext`));
        return filterUnprocessed(collected);
      },
    },
    "old.reddit.com": {
      name: "Reddit (old)",
      findRewriteableElements() {
        const collected = [];
        // Post titles in subreddit listings.
        collected.push(...document.querySelectorAll(`p.title > a.title`));
        // Post + comment bodies (both render via .usertext-body .md).
        collected.push(...document.querySelectorAll(`.usertext-body .md`));
        return filterUnprocessed(collected);
      },
    },
    "www.reddit.com": {
      name: "Reddit",
      findRewriteableElements() {
        const collected = [];
        // Reddit's new design uses Web Components with slots.
        // Post titles in feeds and at the top of post pages.
        collected.push(...document.querySelectorAll(`a[slot="title"], h1[slot="title"], faceplate-tracker[slot="title"] a`));
        // Post body text on post pages.
        collected.push(...document.querySelectorAll(`[slot="text-body"]`));
        // Comment bodies.
        collected.push(...document.querySelectorAll(`[slot="comment"]`));
        return filterUnprocessed(collected);
      },
    },
  };

  const GENERIC_ADAPTER = {
    name: "this page",
    findRewriteableElements() {
      // Heuristic: paragraphs of prose inside articles, blockquotes,
      // or anything tagged role="article" / data-testid="tweetText",
      // PLUS headings (so listing pages with sensational titles get
      // covered too).
      const candidates = new Set();
      const proseSelectors = [
        "article p",
        "blockquote p",
        '[role="article"] p',
        '[data-testid="tweetText"]',
      ];
      for (const selector of proseSelectors) {
        document.querySelectorAll(selector).forEach((element) => {
          const text = element.innerText?.trim() || "";
          if (text.length < 30) return;
          candidates.add(element);
        });
      }
      // Headlines — h1/h2/h3 with enough text to be a title, not a UI label.
      document.querySelectorAll("h1, h2, h3").forEach((element) => {
        const text = element.innerText?.trim() || "";
        if (text.length < 12 || text.length > 200) return;
        // Skip headings inside our own UI.
        if (element.closest(`#${NAMESPACE}-root`)) return;
        candidates.add(element);
      });
      return filterUnprocessed(candidates);
    },
  };

  function getActiveSiteAdapter() {
    return SITE_ADAPTERS[location.hostname] || GENERIC_ADAPTER;
  }

  // ────────────────────────────────────────────────────────────────
  // UI INJECTION
  // ────────────────────────────────────────────────────────────────

  function injectFloatingUI() {
    const rootContainer = document.createElement("div");
    rootContainer.id = `${NAMESPACE}-root`;

    rootContainer.innerHTML = `
      <div class="${NAMESPACE}-chat" id="${NAMESPACE}-chat">
        <button class="${NAMESPACE}-chat-toggle"
                id="${NAMESPACE}-chat-toggle"
                aria-label="Open Decaf"
                title="Decaf — rewrite this page">
          <svg viewBox="0 0 24 24" width="22" height="22" fill="none">
            <path d="M5 9 H17 V14 A4 4 0 0 1 13 18 H9 A4 4 0 0 1 5 14 Z"
                  stroke="white" stroke-width="1.7" stroke-linejoin="round"/>
            <path d="M17 11 H19 A2 2 0 0 1 21 13 V14 A2 2 0 0 1 19 16 H17"
                  stroke="white" stroke-width="1.7" stroke-linejoin="round"/>
            <path d="M8 4 V7" stroke="white" stroke-width="1.7" stroke-linecap="round"/>
            <path d="M11 4 V7" stroke="white" stroke-width="1.7" stroke-linecap="round"/>
            <path d="M14 4 V7" stroke="white" stroke-width="1.7" stroke-linecap="round"/>
          </svg>
        </button>
        <div class="${NAMESPACE}-chat-panel" id="${NAMESPACE}-chat-panel">
          <div class="${NAMESPACE}-chat-header">
            <div class="${NAMESPACE}-chat-status-dot"></div>
            <div class="${NAMESPACE}-chat-title">Decaf</div>
            <div class="${NAMESPACE}-chat-subtitle">on-device · runs in your browser</div>
          </div>
          <div class="${NAMESPACE}-chat-messages" id="${NAMESPACE}-chat-messages"></div>
          <form class="${NAMESPACE}-chat-form" id="${NAMESPACE}-chat-form">
            <input class="${NAMESPACE}-chat-input"
                   id="${NAMESPACE}-chat-input"
                   type="text"
                   placeholder="How should this page be rewritten?"
                   autocomplete="off"
                   spellcheck="false" />
          </form>
          <div class="${NAMESPACE}-chat-suggestions" id="${NAMESPACE}-chat-suggestions">
            <button class="${NAMESPACE}-suggestion-chip" data-rule="Keep all the facts and the writer's stance, but make every comment polite and constructive.">make it polite</button>
            <button class="${NAMESPACE}-suggestion-chip" data-rule="Rewrite each comment so the angrier the original, the more it reads like a confused, slightly self-defeating librarian. Keep facts and stance.">silly mode</button>
            <button class="${NAMESPACE}-suggestion-chip" data-rule="Rewrite each comment as a one-sentence dry, factual summary of its actual point. No tone, no rhetoric.">just the point</button>
            <button class="${NAMESPACE}-suggestion-chip" data-rule="Translate every comment into pirate speak. Keep the facts and stance.">pirate speak</button>
          </div>
        </div>
      </div>
    `;

    document.documentElement.appendChild(rootContainer);
  }

  // ────────────────────────────────────────────────────────────────
  // CHAT
  // ────────────────────────────────────────────────────────────────

  let isChatPanelOpen = false;

  function toggleChatPanelOpenClosed() {
    isChatPanelOpen = !isChatPanelOpen;
    const chatPanel = document.getElementById(`${NAMESPACE}-chat-panel`);
    chatPanel.classList.toggle(`${NAMESPACE}-chat-panel-open`, isChatPanelOpen);
    if (isChatPanelOpen) {
      document.getElementById(`${NAMESPACE}-chat-input`)?.focus();
    }
  }

  function appendChatMessage(role, text) {
    const messagesContainer = document.getElementById(`${NAMESPACE}-chat-messages`);
    const messageElement = document.createElement("div");
    messageElement.className = `${NAMESPACE}-chat-msg ${NAMESPACE}-chat-msg-${role}`;
    messageElement.textContent = text;
    messagesContainer.appendChild(messageElement);
    messagesContainer.scrollTop = messagesContainer.scrollHeight;
    return messageElement;
  }

  function setChatMessageText(messageElement, text) {
    messageElement.textContent = text;
    const messagesContainer = document.getElementById(`${NAMESPACE}-chat-messages`);
    messagesContainer.scrollTop = messagesContainer.scrollHeight;
  }

  // ────────────────────────────────────────────────────────────────
  // PER-ELEMENT REWRITE (streaming)
  // ────────────────────────────────────────────────────────────────

  /**
   * Open a streaming port to the background, send the rewrite request,
   * and update the live element's text on every chunk. Resolves with
   * `{ok, result, aborted}` when the stream ends.
   *
   * `liveTextNode` is the element whose .textContent gets updated as
   * Nano streams. Updating live (rather than waiting for the full
   * result) is the visible-magic moment of the demo: the user watches
   * each comment morph in real time.
   */
  function streamRewriteIntoElement(userRule, originalText, liveTextNode) {
    return new Promise((resolve) => {
      const port = chrome.runtime.connect({ name: `${NAMESPACE}-stream` });
      port.postMessage({ type: "rewrite", userRule, originalText });

      let didResolve = false;
      const settle = (value) => {
        if (didResolve) return;
        didResolve = true;
        resolve(value);
      };

      port.onMessage.addListener((message) => {
        if (message.type === "rewrite-chunk") {
          // Live DOM update — replace the element's text content with
          // the partial rewritten string. textContent is intentional:
          // it strips the original child nodes (links, code blocks,
          // etc.) but the original HTML is stashed in the element's
          // dataset so the ↺ revert can put everything back exactly
          // as it was.
          liveTextNode.textContent = message.text;
        } else if (message.type === "rewrite-final") {
          settle({ ok: true, result: message.result });
        } else if (message.type === "rewrite-error") {
          settle({ ok: false, error: message.message });
        }
      });

      port.onDisconnect.addListener(() => {
        if (chrome.runtime.lastError) {
          settle({ ok: false, error: chrome.runtime.lastError.message });
        }
      });
    });
  }

  /**
   * Apply the user's rule to a single element. Handles:
   *   - stashing the original innerHTML so the user can revert
   *   - marking the element so the scanner won't re-process it
   *   - injecting the ↺ revert badge after the rewrite lands
   *
   * Skips elements whose extracted text is too short to be worth
   * rewriting (single-word reactions, "Reply" links the heuristic
   * accidentally picked up, etc.).
   */
  async function rewriteSingleElement(targetElement, userRule) {
    const originalHTML = targetElement.innerHTML;
    const originalText = targetElement.innerText.trim();

    // Skip very short fragments — they're almost never opinionated
    // text, just metadata or one-word reactions.
    if (originalText.length < 25) return { skipped: true };

    targetElement.dataset[`${NAMESPACE}State`] = "rewriting";
    targetElement.dataset[`${NAMESPACE}OriginalHtml`] = originalHTML;
    targetElement.classList.add(`${NAMESPACE}-rewriting`);

    const response = await streamRewriteIntoElement(userRule, originalText, targetElement);

    targetElement.classList.remove(`${NAMESPACE}-rewriting`);

    if (!response.ok) {
      // Rewrite failed — restore original verbatim and forget the state
      // so the next run can try again.
      targetElement.innerHTML = originalHTML;
      delete targetElement.dataset[`${NAMESPACE}OriginalHtml`];
      delete targetElement.dataset[`${NAMESPACE}State`];
      return { skipped: false, ok: false, error: response.error };
    }

    const { rewritten, changed } = response.result;

    if (!changed) {
      // Nano said "the original already matches the rule" — restore
      // the original DOM verbatim. We don't show a badge in this case;
      // the comment is just unchanged.
      targetElement.innerHTML = originalHTML;
      delete targetElement.dataset[`${NAMESPACE}OriginalHtml`];
      targetElement.dataset[`${NAMESPACE}State`] = "unchanged";
      return { skipped: false, ok: true, changed: false };
    }

    // Lock in the rewritten text and append the revert badge.
    targetElement.textContent = rewritten;
    targetElement.dataset[`${NAMESPACE}State`] = "rewritten";
    appendRevertBadgeTo(targetElement);

    return { skipped: false, ok: true, changed: true };
  }

  /**
   * Drop a small ↺ button at the end of a rewritten element. Clicking
   * restores the original HTML byte-for-byte and removes the badge.
   * Marks the element as "reverted" so the scanner won't try again
   * within the same run.
   */
  function appendRevertBadgeTo(targetElement) {
    const revertBadge = document.createElement("button");
    revertBadge.className = `${NAMESPACE}-revert-badge`;
    revertBadge.title = "Restore the original";
    revertBadge.textContent = "↺";
    // Stop the click from bubbling to anchor/comment hide handlers
    // on the host site — Reddit and HN both have aggressive event
    // listeners on comment containers.
    revertBadge.addEventListener("click", (clickEvent) => {
      clickEvent.preventDefault();
      clickEvent.stopPropagation();
      const originalHTML = targetElement.dataset[`${NAMESPACE}OriginalHtml`];
      if (typeof originalHTML === "string") {
        targetElement.innerHTML = originalHTML;
      }
      delete targetElement.dataset[`${NAMESPACE}OriginalHtml`];
      targetElement.dataset[`${NAMESPACE}State`] = "reverted";
    });
    targetElement.appendChild(document.createTextNode(" "));
    targetElement.appendChild(revertBadge);
  }

  // ────────────────────────────────────────────────────────────────
  // RUN ORCHESTRATOR (concurrency + status)
  // ────────────────────────────────────────────────────────────────

  let isRunActive = false;

  /**
   * Restore every block we touched in a prior run back to its
   * original HTML so the next run starts on a pristine page. Without
   * this, a follow-up rule (e.g. "now make it 3-word summaries")
   * sees only the leftovers from the previous run — Nano marked
   * everything else as already-processed.
   *
   * Returns the number of blocks restored so we can surface it in the
   * status message.
   */
  function restoreAllPreviouslyProcessedElements() {
    const processedElements = document.querySelectorAll(`[data-${NAMESPACE}-state]`);
    let restoredCount = 0;
    for (const element of processedElements) {
      const state = element.dataset[`${NAMESPACE}State`];
      if (state === "rewritten") {
        const originalHTML = element.dataset[`${NAMESPACE}OriginalHtml`];
        if (typeof originalHTML === "string") {
          element.innerHTML = originalHTML;
          restoredCount += 1;
        }
      }
      // Whatever the state was — rewritten, unchanged, reverted, mid-flight
      // — the next run wants a clean slate.
      delete element.dataset[`${NAMESPACE}State`];
      delete element.dataset[`${NAMESPACE}OriginalHtml`];
      element.classList.remove(`${NAMESPACE}-rewriting`);
    }
    return restoredCount;
  }

  /**
   * Kick off a fresh run with the given user rule. Scans the page for
   * rewriteable elements, then processes them with bounded concurrency
   * (small parallel pool). Posts live status to the chat as it goes.
   *
   * Concurrency = 2 keeps the model busy while leaving headroom for
   * other tabs and UI responsiveness. Higher numbers don't actually
   * speed up Nano (single GPU pipeline) and make stuck calls harder
   * to surface.
   */
  async function startRewriteRun(userRule) {
    if (isRunActive) {
      appendChatMessage("assistant", "Already running — let me finish first.");
      return;
    }

    // Pre-flight: confirm the on-device model is actually ready. If
    // the user hasn't downloaded Nano yet, point them at the popup
    // for setup instead of leaving them watching a silent chat. This
    // is how we surface "you haven't downloaded the model" without
    // adding latency to the happy path (the check is ~2ms).
    const availabilityCheck = await new Promise((resolve) => {
      chrome.runtime.sendMessage({ type: "availability_check" }, (response) => {
        resolve(response);
      });
    });

    if (!availabilityCheck?.ok || availabilityCheck.status !== "available") {
      const status = availabilityCheck?.status ?? "missing_api";
      if (status === "missing_api") {
        appendChatMessage(
          "assistant",
          "Gemini Nano isn't available in this browser. Decaf needs Chrome 138+ — open chrome://on-device-internals to check."
        );
      } else if (status === "downloadable" || status === "downloading") {
        appendChatMessage(
          "assistant",
          "Gemini Nano hasn't been downloaded yet. Click the Decaf icon in the Chrome toolbar to start setup (~4 GB, one time)."
        );
      } else {
        appendChatMessage(
          "assistant",
          `On-device model status: ${status}. Open chrome://on-device-internals to investigate.`
        );
      }
      return;
    }

    isRunActive = true;

    // Reset anything from a previous run so the new rule applies to
    // the full page, not just the leftovers Nano didn't touch last time.
    const restoredCount = restoreAllPreviouslyProcessedElements();
    if (restoredCount > 0) {
      console.log(`[Decaf] restored ${restoredCount} previously-rewritten blocks before new run`);
    }

    const adapter = getActiveSiteAdapter();
    const elements = adapter.findRewriteableElements();

    if (elements.length === 0) {
      appendChatMessage(
        "assistant",
        `Nothing to rewrite on ${adapter.name}. Try a page with comments or articles.`
      );
      isRunActive = false;
      return;
    }

    const statusMessage = appendChatMessage(
      "assistant",
      `Rewriting ${elements.length} blocks on ${adapter.name}…`
    );

    let completedCount = 0;
    let changedCount = 0;
    const CONCURRENCY = 2;
    const queue = [...elements];

    async function processOne() {
      while (queue.length > 0) {
        const element = queue.shift();
        try {
          const outcome = await rewriteSingleElement(element, userRule);
          completedCount += 1;
          if (outcome.ok && outcome.changed) changedCount += 1;
          setChatMessageText(
            statusMessage,
            `Rewriting ${completedCount} / ${elements.length}…`
          );
        } catch (error) {
          completedCount += 1;
          console.error(`[Decaf] failed on element:`, error);
        }
      }
    }

    const workers = Array.from({ length: Math.min(CONCURRENCY, queue.length) }, () => processOne());
    await Promise.all(workers);

    setChatMessageText(
      statusMessage,
      `Done. ${changedCount} of ${elements.length} blocks rewritten — click ↺ on any block to see the original.`
    );
    isRunActive = false;
  }

  async function handleChatFormSubmit(formSubmitEvent) {
    formSubmitEvent.preventDefault();

    const inputElement = document.getElementById(`${NAMESPACE}-chat-input`);
    const userRule = inputElement.value.trim();
    if (!userRule) return;
    inputElement.value = "";

    appendChatMessage("user", userRule);
    await startRewriteRun(userRule);
  }

  function handleSuggestionChipClick(clickEvent) {
    const ruleText = clickEvent.currentTarget.dataset.rule;
    if (!ruleText) return;
    const inputElement = document.getElementById(`${NAMESPACE}-chat-input`);
    inputElement.value = ruleText;
    inputElement.focus();
  }

  // ────────────────────────────────────────────────────────────────
  // BOOT
  // ────────────────────────────────────────────────────────────────

  function boot() {
    injectFloatingUI();
    document
      .getElementById(`${NAMESPACE}-chat-toggle`)
      ?.addEventListener("click", toggleChatPanelOpenClosed);
    document
      .getElementById(`${NAMESPACE}-chat-form`)
      ?.addEventListener("submit", handleChatFormSubmit);
    document
      .querySelectorAll(`.${NAMESPACE}-suggestion-chip`)
      .forEach((chip) => chip.addEventListener("click", handleSuggestionChipClick));
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot, { once: true });
  } else {
    boot();
  }
})();
