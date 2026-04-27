// popup.js — Decaf onboarding panel.
//
// First-run flow: detect whether Gemini Nano is ready, prompt the
// user to download it if not, and stream live download progress so
// they can leave the popup open while it goes. Once the model is
// available, surface a clear "you're ready" state.
//
// We deliberately call LanguageModel directly from this popup
// (instead of routing through the background worker) for the
// availability check — that way the popup stays honest even if the
// worker has crashed or hasn't booted yet.

const statusCard = document.getElementById("status-card");
const setupButton = document.getElementById("setup-button");
const troubleshoot = document.getElementById("troubleshoot");
const downloadProgressContainer = document.getElementById("download-progress");
const downloadProgressFill = document.getElementById("download-progress-fill");

function setStatus(toneClass, message) {
  statusCard.className = `status-card ${toneClass}`;
  statusCard.textContent = message;
}

function showSetupButton(label) {
  setupButton.style.display = "block";
  setupButton.textContent = label;
  setupButton.disabled = false;
}

function hideSetupButton() {
  setupButton.style.display = "none";
}

function showProgressBar() {
  downloadProgressContainer.style.display = "block";
}

function hideProgressBar() {
  downloadProgressContainer.style.display = "none";
}

function setProgress(percent) {
  downloadProgressFill.style.width = `${percent}%`;
}

/**
 * Check whether Gemini Nano is available on this device + Chrome
 * version, and update the panel accordingly. Called on popup open
 * and again after a download finishes.
 */
async function refreshAvailabilityState() {
  if (typeof LanguageModel === "undefined") {
    setStatus(
      "status-bad",
      "Gemini Nano (Prompt API) isn't available in this browser. Decaf needs Chrome 138+."
    );
    troubleshoot.style.display = "block";
    troubleshoot.open = true;
    return;
  }

  try {
    const availability = await LanguageModel.availability({
      expectedInputs: [{ type: "text", languages: ["en"] }],
      expectedOutputs: [{ type: "text", languages: ["en"] }],
    });

    if (availability === "available") {
      setStatus("status-ok", "✓ Decaf is ready. Click the floating cup on any page with comments.");
      hideSetupButton();
      hideProgressBar();
    } else if (availability === "downloadable") {
      setStatus(
        "status-pending",
        "Gemini Nano can run on this device but hasn't been downloaded yet. ~4 GB, one time only."
      );
      showSetupButton("Download Gemini Nano");
      troubleshoot.style.display = "block";
    } else if (availability === "downloading") {
      setStatus("status-pending", "Downloading Gemini Nano… you can leave this open.");
      showProgressBar();
      hideSetupButton();
    } else {
      setStatus(
        "status-bad",
        `Status: ${availability}. Open chrome://on-device-internals to investigate.`
      );
      troubleshoot.style.display = "block";
    }
  } catch (error) {
    setStatus("status-bad", `Capability check failed: ${error.message}`);
    troubleshoot.style.display = "block";
  }
}

/**
 * Trigger the model download by creating a session with a monitor.
 * The browser auto-starts the download as a side effect of create()
 * when availability is "downloadable". The session itself is throwaway
 * — we just want the download kicked off; the background worker will
 * spin up its own session the next time the user submits a rule.
 */
async function startModelDownload() {
  setupButton.disabled = true;
  setupButton.textContent = "Starting download…";
  showProgressBar();

  try {
    const throwawaySession = await LanguageModel.create({
      expectedInputs: [{ type: "text", languages: ["en"] }],
      expectedOutputs: [{ type: "text", languages: ["en"] }],
      monitor(monitor) {
        monitor.addEventListener("downloadprogress", (event) => {
          const percent = Math.min(100, Math.round((event.loaded || 0) * 100));
          setProgress(percent);
          setStatus("status-pending", `Downloading Gemini Nano… ${percent}%`);
        });
      },
    });
    // Session is no longer needed — the background worker will create
    // its own warm session on the next user request.
    try { throwawaySession.destroy(); } catch { /* ignore */ }

    setStatus("status-ok", "✓ Decaf is ready. Click the floating cup on any page.");
    hideProgressBar();
    hideSetupButton();
  } catch (error) {
    setStatus("status-bad", `Download failed: ${error.message}`);
    setupButton.disabled = false;
    setupButton.textContent = "Try again";
    troubleshoot.style.display = "block";
    troubleshoot.open = true;
  }
}

setupButton.addEventListener("click", startModelDownload);

// Open the Chrome Prompt API doc when the inline link is clicked.
// We use chrome.tabs.create rather than a plain href because Chrome
// extension popups disallow navigation in the popup chrome itself.
document.getElementById("prompt-api-link")?.addEventListener("click", (clickEvent) => {
  clickEvent.preventDefault();
  chrome.tabs.create({ url: "https://developer.chrome.com/docs/ai/prompt-api" });
});

// Forward live download progress events from the background worker
// so a download started from a chat run also updates this popup if
// the user happens to be looking at it.
chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === "model_download_progress") {
    showProgressBar();
    const percent = Math.min(100, Math.round((message.loaded || 0) * 100));
    setProgress(percent);
    setStatus("status-pending", `Downloading Gemini Nano… ${percent}%`);
    if (percent >= 100) {
      setTimeout(() => {
        setStatus("status-ok", "✓ Decaf is ready. Click the floating cup on any page.");
        hideProgressBar();
        hideSetupButton();
      }, 600);
    }
  }
});

// Initial check on popup open.
refreshAvailabilityState();
