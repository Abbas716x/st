/**
 * Study-Bot — app.js
 * Core application logic: file extraction, quality checks, auto-indexing,
 * chunked batch generation (e.g., 20 MCQ as 10+10), strict book grounding,
 * API/Proxy adapter, manual subscription activation, and UI state.
 */

(() => {
  "use strict";

  /* ---------------- Configuration ---------------- */
  const CONFIG = {
    FREE_DAILY_LIMIT: 10,
    FREE_MAX_BOOKS: 2,
    LOW_TEXT_THRESHOLD: 30,
    MCQ_BATCH_SIZE: 10,
    MAX_CONTEXT_CHARS: 14000,
    DEMO_CODES: new Set(["SB-PRO-2026-DEMO", "SB-5000-IQD-LIVE"]),
    SUB_DAYS: 30,
  };

  const DEFAULT_API_SETTINGS = {
    mode: "local", // "local" | "proxy" | "direct"
    proxyUrl: "",
    proxyToken: "",
    provider: "gemini", // "gemini" | "openai"
    baseUrl: "https://api.openai.com/v1/chat/completions",
    model: "gemini-2.0-flash",
    apiKey: "",
  };

  const ARABIC_STOPWORDS = new Set([
    "من", "إلى", "الى", "في", "على", "عن", "مع", "هذا", "هذه", "ذلك", "تلك",
    "الذي", "التي", "الذين", "ما", "ماذا", "كيف", "لماذا", "أين", "متى", "هل",
    "كان", "كانت", "يكون", "أن", "إن", "او", "أو", "ثم", "بل", "لكن", "لا",
    "لم", "لن", "قد", "هو", "هي", "هم", "نحن", "أنا", "أنت", "لي", "لك",
    "كل", "بعض", "غير", "بين", "عند", "بعد", "قبل", "خلال", "حول", "فقط",
    "the", "and", "for", "with", "that", "this", "from", "are", "was", "were",
  ]);

  /* ---------------- Runtime State ---------------- */
  const state = {
    books: [],
    activeBook: null,
    messages: [],
    apiSettings: { ...DEFAULT_API_SETTINGS },
    subscription: { active: false, code: "", expiresAt: 0 },
    usage: { date: todayKey(), count: 0 },
    theme: "ultra-dark",
    isBusy: false,
  };

  /* ---------------- DOM References ---------------- */
  const dom = {};

  function cacheDom() {
    const ids = [
      "sidebar", "sidebarBackdrop", "toggleSidebarBtn", "closeSidebarBtn",
      "sidebarUploadBtn", "planBadge", "quotaText", "quotaFill",
      "openActivateFromSidebar", "booksCount", "booksList", "clearLibraryBtn",
      "themeToggleBtn", "themeLabel", "statusDot", "activeBookTitle",
      "sessionStatus", "bookInfoBtn", "settingsBtn", "progressBanner",
      "progressText", "progressCounter", "progressFill", "qualityBanner",
      "qualityText", "dismissQualityBtn", "chatContainer", "welcomeView",
      "dropZone", "messagesList", "quickPrompts", "chatForm", "fileInput",
      "attachBtn", "messageInput", "sendBtn", "settingsModal", "apiModeSelect",
      "proxyFields", "proxyUrlInput", "proxyTokenInput", "directFields",
      "apiProviderSelect", "apiBaseUrlInput", "apiModelInput", "apiKeyInput",
      "saveApiSettingsBtn", "subStatusSummary", "activationCodeInput",
      "activateCodeBtn", "deactivateCodeBtn", "bookInfoModal", "bookInfoTitle",
      "bookInfoBody", "toastContainer",
    ];
    ids.forEach((id) => {
      dom[id] = document.getElementById(id);
    });
  }

  /* ---------------- Helpers ---------------- */
  function todayKey() {
    return new Date().toISOString().slice(0, 10);
  }

  function uid(prefix = "id") {
    return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  }

  function formatBytes(bytes) {
    if (!bytes) return "0 KB";
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  function normalizeArabic(text) {
    return String(text || "")
      .toLowerCase()
      .replace(/[\u064B-\u065F\u0670]/g, "") // remove diacritics
      .replace(/[أإآ]/g, "ا")
      .replace(/ة/g, "ه")
      .replace(/ى/g, "ي");
  }

  function tokenize(text) {
    return normalizeArabic(text)
      .split(/[^\p{L}\p{N}]+/u)
      .filter((t) => t.length >= 2 && !ARABIC_STOPWORDS.has(t));
  }

  function isProActive() {
    return Boolean(state.subscription.active && state.subscription.expiresAt > Date.now());
  }

  function getRemainingQuota() {
    if (isProActive()) return Infinity;
    if (state.usage.date !== todayKey()) {
      state.usage = { date: todayKey(), count: 0 };
    }
    return Math.max(0, CONFIG.FREE_DAILY_LIMIT - state.usage.count);
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function renderMarkdownLight(raw) {
    let html = escapeHtml(raw);
    html = html.replace(/^###\s+(.+)$/gm, "<h4>$1</h4>");
    html = html.replace(/^##\s+(.+)$/gm, "<h4>$1</h4>");
    html = html.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
    html = html.replace(/`([^`]+)`/g, "<code>$1</code>");
    return html;
  }

  function showToast(message, type = "info", duration = 3800) {
    const el = document.createElement("div");
    el.className = `toast ${type}`;
    el.textContent = message;
    dom.toastContainer.appendChild(el);
    setTimeout(() => {
      el.style.opacity = "0";
      el.style.transform = "translateY(-8px)";
      el.style.transition = "all 220ms ease";
      setTimeout(() => el.remove(), 240);
    }, duration);
  }

  function setProgress(visible, text = "", percent = 0, counterText = "") {
    dom.progressBanner.hidden = !visible;
    if (!visible) return;
    dom.progressText.textContent = text;
    const pct = Math.min(100, Math.max(0, Math.round(percent)));
    dom.progressFill.style.width = `${pct}%`;
    dom.progressCounter.textContent = counterText || `${pct}%`;
  }

  function showQualityWarning(book) {
    if (!book) {
      dom.qualityBanner.hidden = true;
      return;
    }
    const parts = [];
    if (book.emptyPages?.length) {
      parts.push(`صفحات فارغة: ${book.emptyPages.join("، ")}`);
    }
    if (book.lowTextPages?.length) {
      parts.push(`صفحات مصورة أو ضعيفة النص: ${book.lowTextPages.join("، ")}`);
    }
    if (parts.length) {
      dom.qualityText.textContent =
        `تنبيه جودة الاستخراج — ${parts.join(" | ")}. قد لا تكون الإجابات دقيقة لهذه الصفحات بدون OCR.`;
      dom.qualityBanner.hidden = false;
    } else {
      dom.qualityBanner.hidden = true;
    }
  }

  /* ---------------- Initialization ---------------- */
  async function init() {
    cacheDom();
    bindEvents();

    // Configure PDF.js worker if loaded
    if (window.pdfjsLib) {
      window.pdfjsLib.GlobalWorkerOptions.workerSrc =
        "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
    }

    try {
      await StudyStorage.openDB();
      state.theme = await StudyStorage.getSetting("theme", "ultra-dark");
      state.apiSettings = {
        ...DEFAULT_API_SETTINGS,
        ...(await StudyStorage.getSetting("apiSettings", {})),
      };
      state.subscription = await StudyStorage.getSetting("subscription", {
        active: false,
        code: "",
        expiresAt: 0,
      });
      state.usage = await StudyStorage.getSetting("usage", {
        date: todayKey(),
        count: 0,
      });
      state.books = await StudyStorage.getAllBooks();

      const lastBookId = await StudyStorage.getSetting("activeBookId", null);
      if (lastBookId) {
        const found = state.books.find((b) => b.id === lastBookId);
        if (found) await selectBook(found.id, false);
      }
    } catch (err) {
      console.error(err);
      showToast(err.message || "تعذر تهيئة التخزين المحلي.", "error");
    }

    applyTheme(state.theme);
    syncSettingsForm();
    renderPlanUI();
    renderLibrary();
    renderWorkspace();
  }

  /* ---------------- Event Binding ---------------- */
  function bindEvents() {
    // Sidebar controls
    dom.toggleSidebarBtn.addEventListener("click", toggleSidebar);
    dom.closeSidebarBtn.addEventListener("click", closeMobileSidebar);
    dom.sidebarBackdrop.addEventListener("click", closeMobileSidebar);

    // Upload triggers
    const triggerUpload = () => dom.fileInput.click();
    dom.sidebarUploadBtn.addEventListener("click", triggerUpload);
    dom.attachBtn.addEventListener("click", triggerUpload);
    dom.dropZone.addEventListener("click", triggerUpload);
    dom.dropZone.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        triggerUpload();
      }
    });

    dom.fileInput.addEventListener("change", (e) => {
      const file = e.target.files?.[0];
      if (file) handleFileUpload(file);
      e.target.value = "";
    });

    // Drag & Drop
    ["dragenter", "dragover"].forEach((evt) => {
      dom.dropZone.addEventListener(evt, (e) => {
        e.preventDefault();
        dom.dropZone.classList.add("dragover");
      });
    });
    ["dragleave", "drop"].forEach((evt) => {
      dom.dropZone.addEventListener(evt, (e) => {
        e.preventDefault();
        dom.dropZone.classList.remove("dragover");
      });
    });
    dom.dropZone.addEventListener("drop", (e) => {
      const file = e.dataTransfer?.files?.[0];
      if (file) handleFileUpload(file);
    });

    // Library actions
    dom.clearLibraryBtn.addEventListener("click", handleClearLibrary);

    // Theme toggle
    dom.themeToggleBtn.addEventListener("click", async () => {
      state.theme = state.theme === "ultra-dark" ? "light" : "ultra-dark";
      applyTheme(state.theme);
      await StudyStorage.saveSetting("theme", state.theme);
    });

    // Quality banner dismiss
    dom.dismissQualityBtn.addEventListener("click", () => {
      dom.qualityBanner.hidden = true;
    });

    // Modals
    dom.settingsBtn.addEventListener("click", () => openModal("settingsModal", "apiTab"));
    dom.openActivateFromSidebar.addEventListener("click", () => {
      closeMobileSidebar();
      openModal("settingsModal", "subTab");
    });
    dom.bookInfoBtn.addEventListener("click", openBookInfoModal);

    document.querySelectorAll("[data-close-modal]").forEach((btn) => {
      btn.addEventListener("click", () => closeModal(btn.dataset.closeModal));
    });

    document.querySelectorAll(".tab-btn").forEach((btn) => {
      btn.addEventListener("click", () => switchModalTab(btn.dataset.tab));
    });

    // API Settings
    dom.apiModeSelect.addEventListener("change", updateApiFieldVisibility);
    dom.apiProviderSelect.addEventListener("change", () => {
      if (dom.apiProviderSelect.value === "gemini") {
        dom.apiModelInput.value = "gemini-2.0-flash";
      } else {
        dom.apiModelInput.value = "gpt-4o-mini";
      }
    });
    dom.saveApiSettingsBtn.addEventListener("click", handleSaveApiSettings);

    // Subscription Activation
    dom.activateCodeBtn.addEventListener("click", handleActivateCode);
    dom.deactivateCodeBtn.addEventListener("click", handleDeactivateCode);

    // Chat Composer
    dom.chatForm.addEventListener("submit", (e) => {
      e.preventDefault();
      handleSendMessage();
    });

    dom.messageInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        handleSendMessage();
      }
    });

    dom.messageInput.addEventListener("input", autoResizeTextarea);

    // Quick prompt chips
    dom.quickPrompts.addEventListener("click", (e) => {
      const chip = e.target.closest(".chip");
      if (!chip) return;
      dom.messageInput.value = chip.dataset.prompt;
      autoResizeTextarea();
      handleSendMessage();
    });
  }

  function autoResizeTextarea() {
    dom.messageInput.style.height = "auto";
    dom.messageInput.style.height = `${Math.min(dom.messageInput.scrollHeight, 150)}px`;
  }

  /* ---------------- UI Helpers ---------------- */
  function applyTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);
    dom.themeLabel.textContent = theme === "ultra-dark" ? "الوضع الفاتح" : "Ultra Dark";
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute("content", theme === "ultra-dark" ? "#05070a" : "#f4f7f9");
    }
  }

  function toggleSidebar() {
    if (window.innerWidth <= 820) {
      const isOpen = dom.sidebar.classList.toggle("open");
      dom.sidebar.classList.remove("collapsed");
      dom.sidebarBackdrop.classList.toggle("visible", isOpen);
    } else {
      dom.sidebar.classList.toggle("collapsed");
    }
  }

  function closeMobileSidebar() {
    if (window.innerWidth <= 820) {
      dom.sidebar.classList.remove("open");
      dom.sidebarBackdrop.classList.remove("visible");
    }
  }

  function openModal(id, tabId) {
    const modal = document.getElementById(id);
    if (!modal) return;
    modal.hidden = false;
    if (tabId) switchModalTab(tabId);
  }

  function closeModal(id) {
    const modal = document.getElementById(id);
    if (modal) modal.hidden = true;
  }

  function switchModalTab(tabId) {
    document.querySelectorAll(".tab-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.tab === tabId);
    });
    document.querySelectorAll(".tab-panel").forEach((p) => {
      p.classList.toggle("active", p.id === tabId);
    });
  }

  function renderPlanUI() {
    const pro = isProActive();
    if (pro) {
      const daysLeft = Math.max(
        1,
        Math.ceil((state.subscription.expiresAt - Date.now()) / (1000 * 60 * 60 * 24))
      );
      dom.planBadge.textContent = "Pro مفعّل";
      dom.planBadge.className = "badge badge-pro";
      dom.quotaText.textContent = `غير محدود • ${daysLeft} يوم`;
      dom.quotaFill.style.width = "100%";
      dom.subStatusSummary.textContent = `الحالة الحالية: مشترك Pro (${daysLeft} يوم متبقية)`;
      dom.deactivateCodeBtn.hidden = false;
    } else {
      const remaining = getRemainingQuota();
      const pct = (remaining / CONFIG.FREE_DAILY_LIMIT) * 100;
      dom.planBadge.textContent = "الباقة المجانية";
      dom.planBadge.className = "badge badge-neutral";
      dom.quotaText.textContent = `${remaining} / ${CONFIG.FREE_DAILY_LIMIT} متبقية`;
      dom.quotaFill.style.width = `${pct}%`;
      dom.subStatusSummary.textContent = "الحالة الحالية: الباقة المجانية";
      dom.deactivateCodeBtn.hidden = true;
    }
  }

  function renderLibrary() {
    dom.booksCount.textContent = String(state.books.length);
    if (!state.books.length) {
      dom.booksList.innerHTML = `<div class="empty-library">المكتبة فارغة حالياً. ارفع أول كتاب أو ملف للبدء.</div>`;
      return;
    }

    dom.booksList.innerHTML = state.books
      .map((book) => {
        const isActive = state.activeBook && state.activeBook.id === book.id;
        return `
          <div class="book-item ${isActive ? "active" : ""}" data-book-id="${escapeHtml(book.id)}" role="listitem">
            <div class="book-item-ext">${escapeHtml(book.type)}</div>
            <div class="book-item-meta">
              <div class="book-item-name" title="${escapeHtml(book.name)}">${escapeHtml(book.name)}</div>
              <div class="book-item-sub">${book.pageCount} صفحة • ${book.wordCount.toLocaleString("en")} كلمة</div>
            </div>
            <button class="book-delete-btn" type="button" data-delete-id="${escapeHtml(book.id)}" title="حذف الكتاب" aria-label="حذف ${escapeHtml(book.name)}">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
                <polyline points="3 6 5 6 21 6"></polyline>
                <path d="M19 6l-1 14H6L5 6"></path>
                <path d="M10 11v6M14 11v6"></path>
              </svg>
            </button>
          </div>
        `;
      })
      .join("");

    dom.booksList.querySelectorAll(".book-item").forEach((el) => {
      el.addEventListener("click", (e) => {
        const deleteBtn = e.target.closest("[data-delete-id]");
        if (deleteBtn) {
          e.stopPropagation();
          handleDeleteBook(deleteBtn.dataset.deleteId);
          return;
        }
        selectBook(el.dataset.bookId, true);
      });
    });
  }

  function renderWorkspace() {
    const book = state.activeBook;
    if (!book) {
      dom.activeBookTitle.textContent = "لا يوجد كتاب نشط";
      dom.sessionStatus.textContent = "ارفع ملفاً للبدء بالدراسة والتحليل";
      dom.statusDot.classList.remove("online");
      dom.bookInfoBtn.hidden = true;
      dom.welcomeView.hidden = false;
      dom.messagesList.hidden = true;
      dom.quickPrompts.hidden = true;
      showQualityWarning(null);
      return;
    }

    dom.activeBookTitle.textContent = book.name;
    const modeLabel =
      state.apiSettings.mode === "proxy"
        ? "Proxy آمن"
        : state.apiSettings.mode === "direct"
        ? `API مباشر (${state.apiSettings.provider})`
        : "الوضع المحلي الذكي";
    dom.sessionStatus.textContent = `${book.pageCount} صفحة • ${modeLabel}`;
    dom.statusDot.classList.add("online");
    dom.bookInfoBtn.hidden = false;
    dom.welcomeView.hidden = true;
    dom.messagesList.hidden = false;
    dom.quickPrompts.hidden = false;
    showQualityWarning(book);
    renderMessages();
  }

  function renderMessages() {
    dom.messagesList.innerHTML = state.messages
      .map((msg) => {
        const time = new Date(msg.timestamp || Date.now()).toLocaleTimeString("ar-IQ", {
          hour: "2-digit",
          minute: "2-digit",
        });
        const citationHtml = msg.pages?.length
          ? `<span class="citation-badge">المصادر: ص ${msg.pages.slice(0, 6).join("، ")}</span>`
          : "";

        return `
          <article class="message ${msg.role}">
            <div class="message-bubble">${renderMarkdownLight(msg.content)}</div>
            <div class="message-footer">
              <div style="display:flex;align-items:center;gap:8px;">
                <span>${msg.role === "user" ? "أنت" : "Study-Bot"} • ${time}</span>
                ${citationHtml}
              </div>
              ${
                msg.role === "assistant"
                  ? `<button class="copy-btn" type="button" data-copy-id="${escapeHtml(msg.id)}">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
                        <rect x="9" y="9" width="13" height="13" rx="2"></rect>
                        <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
                      </svg>
                      <span>نسخ</span>
                    </button>`
                  : ""
              }
            </div>
          </article>
        `;
      })
      .join("");

    dom.messagesList.querySelectorAll(".copy-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const msg = state.messages.find((m) => m.id === btn.dataset.copyId);
        if (!msg) return;
        navigator.clipboard.writeText(msg.content).then(() => {
          const span = btn.querySelector("span");
          span.textContent = "تم النسخ ✓";
          setTimeout(() => (span.textContent = "نسخ"), 1600);
        });
      });
    });

    dom.chatContainer.scrollTop = dom.chatContainer.scrollHeight;
  }

  /* ---------------- File Upload & Extraction ---------------- */
  async function handleFileUpload(file) {
    if (state.isBusy) {
      showToast("يرجى الانتظار حتى تكتمل العملية الحالية.", "warning");
      return;
    }

    if (!isProActive() && state.books.length >= CONFIG.FREE_MAX_BOOKS) {
      showToast(
        `وصلت للحد الأقصى للباقة المجانية (${CONFIG.FREE_MAX_BOOKS} كتب). احذف كتاباً أو فعّل اشتراك Pro.`,
        "warning",
        5000
      );
      openModal("settingsModal", "subTab");
      return;
    }

    const ext = (file.name.split(".").pop() || "").toLowerCase();
    const allowed = ["pdf", "txt", "md", "json", "csv"];
    if (!allowed.includes(ext)) {
      showToast("نوع الملف غير مدعوم. استخدم PDF أو TXT أو MD أو JSON أو CSV.", "error");
      return;
    }

    state.isBusy = true;
    closeMobileSidebar();
    setProgress(true, `جاري قراءة "${file.name}"...`, 8, "بدء");

    try {
      let extracted;
      if (ext === "pdf") {
        extracted = await extractPdf(file);
      } else if (ext === "json") {
        extracted = await extractJson(file);
      } else if (ext === "csv") {
        extracted = await extractCsv(file);
      } else {
        extracted = await extractTextFile(file, ext);
      }

      setProgress(true, "جاري تحليل المحتوى وبناء الفهرس المرجعي...", 90, "تحليل");
      const analysis = analyzeBook(extracted.pages);

      const book = {
        id: uid("book"),
        name: file.name,
        type: ext,
        size: file.size,
        pageCount: extracted.pages.length,
        wordCount: analysis.wordCount,
        emptyPages: extracted.emptyPages,
        lowTextPages: extracted.lowTextPages,
        pages: extracted.pages,
        analysis,
      };

      await StudyStorage.saveBook(book);
      state.books = await StudyStorage.getAllBooks();

      const welcomeMsg = buildAutoAnalysisMessage(book);
      await StudyStorage.saveChat(book.id, [welcomeMsg]);

      await selectBook(book.id, false);
      showToast(`تم رفع وتحليل "${book.name}" بنجاح.`, "success");
    } catch (err) {
      console.error(err);
      showToast(err.message || "حدث خطأ أثناء قراءة الملف.", "error", 5000);
    } finally {
      state.isBusy = false;
      setProgress(false);
    }
  }

  async function extractPdf(file) {
    if (!window.pdfjsLib) {
      throw new Error("تعذر تحميل مكتبة PDF.js. تحقق من اتصال الإنترنت وأعد المحاولة.");
    }

    const buffer = await file.arrayBuffer();
    const pdf = await window.pdfjsLib.getDocument({ data: buffer }).promise;
    const total = pdf.numPages;
    const pages = [];
    const emptyPages = [];
    const lowTextPages = [];

    for (let i = 1; i <= total; i++) {
      const page = await pdf.getPage(i);
      const textContent = await page.getTextContent();
      const text = textContent.items
        .map((item) => item.str || "")
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();

      pages.push({ pageNumber: i, text });

      if (!text.length) {
        emptyPages.push(i);
      } else if (text.length < CONFIG.LOW_TEXT_THRESHOLD) {
        lowTextPages.push(i);
      }

      const pct = 10 + (i / total) * 75;
      setProgress(true, `جاري استخراج نصوص PDF...`, pct, `صفحة ${i} / ${total}`);
    }

    return { pages, emptyPages, lowTextPages };
  }

  async function extractTextFile(file) {
    const raw = await file.text();
    const chunkSize = 2400;
    const pages = [];
    const emptyPages = [];
    const clean = raw.trim();

    if (!clean) {
      return { pages: [{ pageNumber: 1, text: "" }], emptyPages: [1], lowTextPages: [] };
    }

    for (let i = 0; i < clean.length; i += chunkSize) {
      const slice = clean.slice(i, i + chunkSize).trim();
      pages.push({ pageNumber: pages.length + 1, text: slice });
    }
    return { pages, emptyPages, lowTextPages: [] };
  }

  async function extractJson(file) {
    const raw = await file.text();
    let formatted = raw;
    try {
      const parsed = JSON.parse(raw);
      formatted = JSON.stringify(parsed, null, 2);
    } catch {
      // keep raw string
    }
    return extractTextFile(new File([formatted], file.name, { type: "text/plain" }));
  }

  async function extractCsv(file) {
    const raw = await file.text();
    const lines = raw.split(/\r?\n/).filter((l) => l.trim());
    if (!lines.length) {
      return { pages: [{ pageNumber: 1, text: "" }], emptyPages: [1], lowTextPages: [] };
    }
    const headers = lines[0].split(",").map((h) => h.trim());
    const rows = lines.slice(1).map((line, idx) => {
      const cols = line.split(",");
      const mapped = headers.map((h, i) => `${h}: ${(cols[i] || "").trim()}`).join(" | ");
      return `سجل ${idx + 1}: ${mapped}`;
    });

    const pages = [];
    const perPage = 25;
    for (let i = 0; i < rows.length; i += perPage) {
      pages.push({
        pageNumber: pages.length + 1,
        text: rows.slice(i, i + perPage).join("\n"),
      });
    }
    return { pages: pages.length ? pages : [{ pageNumber: 1, text: lines[0] }], emptyPages: [], lowTextPages: [] };
  }

  /* ---------------- Auto Analysis & Index ---------------- */
  function analyzeBook(pages) {
    const fullText = pages.map((p) => p.text).join("\n");
    const tokens = tokenize(fullText);
    const freq = new Map();
    tokens.forEach((t) => freq.set(t, (freq.get(t) || 0) + 1));

    const topKeywords = [...freq.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 14)
      .map(([word]) => word);

    const previewLines = [];
    for (const p of pages) {
      if (p.text.length >= 40) {
        previewLines.push(`ص ${p.pageNumber}: ${p.text.slice(0, 140)}...`);
      }
      if (previewLines.length >= 4) break;
    }

    const index = pages.map((p) => ({
      pageNumber: p.pageNumber,
      charCount: p.text.length,
      keywords: tokenize(p.text).slice(0, 20),
    }));

    return {
      wordCount: tokens.length,
      topKeywords,
      summaryPreview: previewLines.join("\n"),
      index,
    };
  }

  function buildAutoAnalysisMessage(book) {
    const issues = [];
    if (book.emptyPages.length) {
      issues.push(`صفحات فارغة: ${book.emptyPages.join("، ")}`);
    }
    if (book.lowTextPages.length) {
      issues.push(`صفحات مصورة/منخفضة النص: ${book.lowTextPages.join("، ")}`);
    }

    const readableCount = book.pageCount - book.emptyPages.length - book.lowTextPages.length;
    const kwText = book.analysis.topKeywords.slice(0, 8).join("، ") || "غير كافية";

    return {
      id: uid("msg"),
      role: "assistant",
      timestamp: Date.now(),
      content: [
        `### تم تحليل الكتاب وتجهيز الذاكرة المرجعية ✅`,
        `**الملف:** ${book.name}`,
        `**عدد الصفحات/الأقسام:** ${book.pageCount} (المقروءة بوضوح: ${Math.max(0, readableCount)})`,
        `**إجمالي الكلمات المفهرسة:** ${book.wordCount.toLocaleString("en")}`,
        `**أبرز المحاور/الكلمات المفتاحية:** ${kwText}`,
        issues.length ? `**تنبيه الجودة:** ${issues.join(" | ")}` : `**حالة النص:** ممتازة وجاهزة للبحث والتلخيص.`,
        `\nيمكنك الآن طرح أي سؤال من محتوى الكتاب، طلب تلخيص نطاق صفحات (مثلاً: *لخص من صفحة 1 إلى 5*)، أو طلب **20 سؤال MCQ** ليتم توليدها على دفعتين (10+10) تلقائياً.`,
      ].join("\n"),
      pages: [],
    };
  }

  /* ---------------- Book Switching & Deletion ---------------- */
  async function selectBook(bookId, closeDrawer = true) {
    const book = state.books.find((b) => b.id === bookId) || (await StudyStorage.getBook(bookId));
    if (!book) return;
    state.activeBook = book;
    state.messages = await StudyStorage.getChat(book.id);
    await StudyStorage.saveSetting("activeBookId", book.id);
    renderLibrary();
    renderWorkspace();
    if (closeDrawer) closeMobileSidebar();
  }

  async function handleDeleteBook(bookId) {
    const target = state.books.find((b) => b.id === bookId);
    if (!target) return;
    if (!confirm(`هل تريد حذف "${target.name}" مع سجل المحادثة الخاص به؟`)) return;

    await StudyStorage.deleteBook(bookId);
    state.books = await StudyStorage.getAllBooks();

    if (state.activeBook?.id === bookId) {
      state.activeBook = null;
      state.messages = [];
      await StudyStorage.saveSetting("activeBookId", null);
    }

    renderLibrary();
    renderWorkspace();
    showToast("تم حذف الكتاب من المكتبة.", "success");
  }

  async function handleClearLibrary() {
    if (!state.books.length) return;
    if (!confirm("هل أنت متأكد من مسح المكتبة بالكامل مع جميع المحادثات؟")) return;

    await StudyStorage.clearLibrary();
    state.books = [];
    state.activeBook = null;
    state.messages = [];
    await StudyStorage.saveSetting("activeBookId", null);

    renderLibrary();
    renderWorkspace();
    showToast("تم مسح المكتبة بالكامل.", "success");
  }

  /* ---------------- Book Info Modal ---------------- */
  function openBookInfoModal() {
    const book = state.activeBook;
    if (!book) return;
    dom.bookInfoTitle.textContent = book.name;
    const readable = Math.max(0, book.pageCount - book.emptyPages.length - book.lowTextPages.length);
    const kws = (book.analysis.topKeywords || [])
      .map((k) => `<span class="keyword-pill">${escapeHtml(k)}</span>`)
      .join("");

    dom.bookInfoBody.innerHTML = `
      <div class="stats-grid">
        <div class="stat-box"><strong>${book.pageCount}</strong><span>عدد الصفحات</span></div>
        <div class="stat-box"><strong>${readable}</strong><span>صفحات مقروءة</span></div>
        <div class="stat-box"><strong>${book.wordCount.toLocaleString("en")}</strong><span>كلمة مفهرسة</span></div>
      </div>
      <div class="info-section">
        <h4>بيانات الملف</h4>
        <div>النوع: <code>${escapeHtml(book.type.toUpperCase())}</code> • الحجم: ${formatBytes(book.size)}</div>
        ${
          book.emptyPages.length || book.lowTextPages.length
            ? `<div style="margin-top:6px;color:var(--warning);">
                صفحات فارغة: ${book.emptyPages.join("، ") || "لا يوجد"} |
                مصورة/ضعيفة النص: ${book.lowTextPages.join("، ") || "لا يوجد"}
              </div>`
            : `<div style="margin-top:6px;color:var(--accent-emerald);">جميع الصفحات تحتوي على نص قابل للبحث.</div>`
        }
      </div>
      <div class="info-section">
        <h4>أبرز الكلمات المفتاحية</h4>
        <div class="keywords-wrap">${kws || "<span>لا توجد كلمات كافية</span>"}</div>
      </div>
      <div class="info-section">
        <h4>مقتطفات من بداية الكتاب</h4>
        <div style="white-space:pre-wrap;color:var(--text-secondary);">${escapeHtml(book.analysis.summaryPreview || "لا يوجد نص.")}</div>
      </div>
    `;
    openModal("bookInfoModal");
  }

  /* ---------------- Retrieval & Strict Grounding ---------------- */
  function parsePageRange(query, maxPage) {
    const m = query.match(/(?:من\s*)?(?:صفح[ةه]|ص)\s*(\d+)\s*(?:إلى|الى|حتى|-|–)\s*(?:صفح[ةه]|ص)?\s*(\d+)/i);
    if (!m) return null;
    const start = Math.max(1, parseInt(m[1], 10));
    const end = Math.min(maxPage, parseInt(m[2], 10));
    return start <= end ? { start, end } : null;
  }

  function retrieveRelevantPages(query, book, maxChars = CONFIG.MAX_CONTEXT_CHARS) {
    const range = parsePageRange(query, book.pageCount);
    if (range) {
      const selected = book.pages.filter((p) => p.pageNumber >= range.start && p.pageNumber <= range.end);
      return packPages(selected, maxChars);
    }

    const qTokens = tokenize(query);
    if (!qTokens.length) {
      return packPages(book.pages.filter((p) => p.text.length > 0).slice(0, 6), maxChars);
    }

    const scored = book.pages
      .filter((p) => p.text.length > 0)
      .map((p) => {
        const norm = normalizeArabic(p.text);
        let score = 0;
        for (const t of qTokens) {
          if (norm.includes(t)) score += 2;
        }
        return { page: p, score };
      })
      .sort((a, b) => b.score - a.score);

    const hits = scored.filter((s) => s.score > 0).map((s) => s.page);
    if (!hits.length) {
      return { text: "", pages: [], hasMatch: false };
    }
    return packPages(hits.slice(0, 8), maxChars);
  }

  function packPages(pages, maxChars) {
    let text = "";
    const nums = [];
    for (const p of pages) {
      const block = `[صفحة ${p.pageNumber}]\n${p.text}\n\n`;
      if (text.length + block.length > maxChars && nums.length > 0) break;
      text += block;
      nums.push(p.pageNumber);
    }
    return { text: text.trim(), pages: nums, hasMatch: nums.length > 0 };
  }

  function detectMcqRequest(query) {
    const isMcq = /mcq|اختيار\s*من\s*متعدد|اسئل[ةه]|أسئل[ةه]|كويز|اختبار/i.test(query);
    if (!isMcq) return 0;
    const countMatch = query.match(/(\d+)/);
    const count = countMatch ? parseInt(countMatch[1], 10) : 10;
    return Math.min(40, Math.max(1, count));
  }

  /* ---------------- Chat Handling & Batching ---------------- */
  async function handleSendMessage() {
    const prompt = dom.messageInput.value.trim();
    if (!prompt || state.isBusy) return;

    if (!state.activeBook) {
      showToast("ارفع كتاباً أولاً حتى أتمكن من الإجابة من محتواه.", "warning");
      return;
    }

    if (getRemainingQuota() <= 0) {
      showToast("استنفدت الحد اليومي المجاني (10 رسائل). فعّل اشتراك Pro للاستمرار.", "error", 5000);
      openModal("settingsModal", "subTab");
      return;
    }

    dom.messageInput.value = "";
    autoResizeTextarea();

    const userMsg = { id: uid("msg"), role: "user", content: prompt, timestamp: Date.now() };
    state.messages.push(userMsg);
    renderMessages();
    await StudyStorage.saveChat(state.activeBook.id, state.messages);

    state.isBusy = true;
    dom.sendBtn.disabled = true;

    try {
      const mcqCount = detectMcqRequest(prompt);
      let reply;

      if (mcqCount > CONFIG.MCQ_BATCH_SIZE) {
        reply = await runBatchedMcq(prompt, mcqCount);
      } else {
        setProgress(true, "جاري البحث داخل الكتاب النشط وتحضير الإجابة...", 45, "معالجة");
        reply = await generateAnswer(prompt);
      }

      const botMsg = {
        id: uid("msg"),
        role: "assistant",
        content: reply.content,
        pages: reply.pages || [],
        timestamp: Date.now(),
      };

      state.messages.push(botMsg);
      await StudyStorage.saveChat(state.activeBook.id, state.messages);

      // Increment daily usage only on success
      if (!isProActive()) {
        if (state.usage.date !== todayKey()) {
          state.usage = { date: todayKey(), count: 0 };
        }
        state.usage.count += 1;
        await StudyStorage.saveSetting("usage", state.usage);
      }

      renderPlanUI();
      renderMessages();
    } catch (err) {
      console.error(err);
      showToast(err.message || "حدث خطأ أثناء توليد الإجابة.", "error", 5000);
      state.messages.push({
        id: uid("msg"),
        role: "assistant",
        content: `تعذر إتمام الطلب: ${err.message || "خطأ غير متوقع."}\nتأكد من إعدادات API/Proxy أو جرّب الوضع المحلي من الإعدادات.`,
        timestamp: Date.now(),
      });
      renderMessages();
    } finally {
      state.isBusy = false;
      dom.sendBtn.disabled = false;
      setProgress(false);
    }
  }

  async function runBatchedMcq(originalPrompt, totalCount) {
    const batchSize = CONFIG.MCQ_BATCH_SIZE;
    const batches = Math.ceil(totalCount / batchSize);
    const mergedParts = [];
    const usedPages = new Set();

    const readablePages = state.activeBook.pages.filter((p) => p.text.length >= 25);

    for (let b = 0; b < batches; b++) {
      const startNum = b * batchSize + 1;
      const countInBatch = Math.min(batchSize, totalCount - b * batchSize);
      const pct = ((b + 0.5) / batches) * 100;

      setProgress(
        true,
        `توليد أسئلة MCQ على دفعات (${countInBatch} سؤال)...`,
        pct,
        `دفعة ${b + 1} / ${batches}`
      );

      // Distribute pages across batches to avoid repetition
      const sliceSize = Math.max(1, Math.ceil(readablePages.length / batches));
      const slicePages = readablePages.slice(b * sliceSize, (b + 1) * sliceSize);
      const packed = packPages(slicePages.length ? slicePages : readablePages, CONFIG.MAX_CONTEXT_CHARS);
      packed.pages.forEach((p) => usedPages.add(p));

      const batchPrompt = `ولّد ${countInBatch} سؤال اختيار من متعدد (MCQ) بدءاً من الرقم ${startNum} حتى ${startNum + countInBatch - 1} حصراً من النص المرفق. لكل سؤال أعطِ 4 خيارات (أ، ب، ج، د) ثم اذكر الإجابة الصحيحة مع رقم الصفحة إن وجد. الطلب الأصلي: ${originalPrompt}`;

      let text;
      if (state.apiSettings.mode === "local") {
        text = localGenerateMcqBatch(slicePages.length ? slicePages : readablePages, startNum, countInBatch);
      } else {
        text = await callRemoteAI(batchPrompt, packed.text, state.activeBook.name);
      }

      mergedParts.push(`### الدفعة ${b + 1} (الأسئلة ${startNum}–${startNum + countInBatch - 1})\n${text}`);
    }

    return {
      content: `### تم توليد ${totalCount} سؤال MCQ بنجاح (${batches} دفعات متتالية)\n\n${mergedParts.join("\n\n")}`,
      pages: [...usedPages].sort((a, b) => a - b),
    };
  }

  async function generateAnswer(prompt) {
    const context = retrieveRelevantPages(prompt, state.activeBook);

    if (state.apiSettings.mode === "local") {
      return localFallbackAnswer(prompt, context);
    }

    if (!context.hasMatch && !/لخص|ملخص|محتوى|فهرس|مصطلح|اسئل|أسئل|mcq/i.test(prompt)) {
      return {
        content: `لم أعثر على معلومة مطابقة داخل الكتاب النشط ("${state.activeBook.name}"). حاول صياغة السؤال بكلمات مفتاحية أدق أو حدّد رقم الصفحة.`,
        pages: [],
      };
    }

    const contextText = context.hasMatch
      ? context.text
      : packPages(state.activeBook.pages.filter((p) => p.text.length > 0), CONFIG.MAX_CONTEXT_CHARS).text;

    const text = await callRemoteAI(prompt, contextText, state.activeBook.name);
    return { content: text, pages: context.pages };
  }

  /* ---------------- Local Smart Fallback (Works Offline) ---------------- */
  function localFallbackAnswer(prompt, context) {
    const isSummary = /لخص|ملخص|أفكار|افكار|نبذ[ةه]/i.test(prompt);
    const isTerms = /مصطلح|تعريف|كلمات/i.test(prompt);
    const mcqCount = detectMcqRequest(prompt);

    if (mcqCount > 0) {
      const readable = state.activeBook.pages.filter((p) => p.text.length >= 25);
      return {
        content: localGenerateMcqBatch(readable, 1, Math.min(mcqCount, CONFIG.MCQ_BATCH_SIZE)),
        pages: readable.slice(0, 6).map((p) => p.pageNumber),
      };
    }

    if (isTerms) {
      return {
        content: [
          `### أبرز المصطلحات والمحاور المتكررة في الكتاب (الوضع المحلي)`,
          state.activeBook.analysis.topKeywords.map((k, i) => `${i + 1}. **${k}**`).join("\n"),
          `\n*ملاحظة:* للحصول على تعاريف معمّقة وصياغة أكاديمية، اربط API أو Proxy من زر الإعدادات.`,
        ].join("\n"),
        pages: [],
      };
    }

    if (!context.hasMatch && !isSummary) {
      return {
        content: `لم ترد هذه المعلومة بوضوح في الصفحات المقروءة من "${state.activeBook.name}".\nتأكد من صياغة السؤال أو تحقّق من تنبيه الصفحات الفارغة/المصورة إن وجد.`,
        pages: [],
      };
    }

    const excerptLines = (context.text || state.activeBook.analysis.summaryPreview)
      .split("\n")
      .filter((l) => l.trim())
      .slice(0, isSummary ? 10 : 7)
      .join("\n");

    return {
      content: [
        isSummary ? `### ملخص مبدئي من الكتاب النشط (الوضع المحلي)` : `### أقرب ما ورد في الكتاب النشط`,
        excerptLines,
        `\n*ملاحظة:* أنت تعمل حالياً على **الوضع المحلي الذكي** بدون مفتاح API. يمكنك ربط مفتاحك أو Proxy من **الإعدادات** للحصول على إجابات وتحليلات أعمق.`,
      ].join("\n"),
      pages: context.pages,
    };
  }

  function localGenerateMcqBatch(pages, startNum, count) {
    const sentences = [];
    for (const p of pages) {
      const parts = p.text
        .split(/[.!؟\n]+/)
        .map((s) => s.trim())
        .filter((s) => s.length >= 35 && s.length <= 180);
      parts.forEach((s) => sentences.push({ pageNumber: p.pageNumber, text: s }));
    }

    if (!sentences.length) {
      return "لا توجد جمل نصية كافية في هذا النطاق لتوليد أسئلة اختيار من متعدد.";
    }

    const keywords = state.activeBook.analysis.topKeywords.length
      ? state.activeBook.analysis.topKeywords
      : ["المفهوم", "القاعدة", "العنصر", "العملية"];

    const questions = [];
    const answers = [];

    for (let i = 0; i < count; i++) {
      const src = sentences[i % sentences.length];
      const words = tokenize(src.text).filter((w) => w.length >= 3);
      const correct = words[0] || keywords[i % keywords.length];
      const distractors = keywords.filter((k) => k !== correct).slice(0, 3);
      while (distractors.length < 3) distractors.push(`خيار ${distractors.length + 1}`);

      const masked = src.text.replace(new RegExp(correct, "i"), "________");
      const qNum = startNum + i;
      const options = [correct, ...distractors];
      const letter = ["أ", "ب", "ج", "د"][i % 4];
      // Rotate options deterministically
      const shift = i % 4;
      const rotated = options.map((_, idx) => options[(idx - shift + 4) % 4]);

      questions.push(
        `**س${qNum} (ص ${src.pageNumber}):** أكمل العبارة وفقاً للنص: «${masked}»\n` +
          `أ) ${rotated[0]}  |  ب) ${rotated[1]}  |  ج) ${rotated[2]}  |  د) ${rotated[3]}`
      );
      answers.push(`س${qNum}: **${letter}** (${correct})`);
    }

    return `${questions.join("\n\n")}\n\n**مفتاح الإجابات:**\n${answers.join(" • ")}`;
  }

  /* ---------------- Remote API / Proxy Adapter ---------------- */
  async function callRemoteAI(userPrompt, contextText, bookName) {
    const systemPrompt =
      `أنت Study-Bot، مساعد دراسي عربي دقيق.\n` +
      `التزم التزاماً صارماً بالإجابة حصراً من المقتطفات المرفقة من كتاب "${bookName}".\n` +
      `اذكر أرقام الصفحات عندما تكون متاحة في المقتطفات.\n` +
      `إذا لم ترد المعلومة في النص المرفق، صرّح بوضوح أن المعلومة غير موجودة في الكتاب النشط دون اختلاق.`;

    const fullUserContent = `مقتطفات من الكتاب:\n${contextText}\n\n---\nالطلب:\n${userPrompt}`;

    const cfg = state.apiSettings;

    // 1) Backend / Proxy Mode (Recommended for production)
    if (cfg.mode === "proxy") {
      if (!cfg.proxyUrl) throw new Error("يرجى إدخال رابط الخادم (Proxy URL) في الإعدادات.");
      const headers = { "Content-Type": "application/json" };
      if (cfg.proxyToken) headers.Authorization = `Bearer ${cfg.proxyToken}`;

      const res = await fetch(cfg.proxyUrl, {
        method: "POST",
        headers,
        body: JSON.stringify({
          systemPrompt,
          prompt: userPrompt,
          context: contextText,
          bookName,
          model: cfg.model,
        }),
      });
      if (!res.ok) throw new Error(`رفض الخادم الطلب (${res.status}).`);
      const data = await res.json();
      return data.reply || data.text || data.content || JSON.stringify(data);
    }

    // 2) Direct API Mode
    if (!cfg.apiKey) throw new Error("يرجى إدخال مفتاح API في الإعدادات أو التبديل إلى الوضع المحلي.");

    if (cfg.provider === "gemini") {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        cfg.model || "gemini-2.0-flash"
      )}:generateContent?key=${encodeURIComponent(cfg.apiKey)}`;

      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: "user", parts: [{ text: fullUserContent }] }],
        }),
      });
      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`خطأ من Gemini API (${res.status}): ${errText.slice(0, 140)}`);
      }
      const data = await res.json();
      return data.candidates?.[0]?.content?.parts?.[0]?.text || "لم يصل رد نصي من النموذج.";
    }

    // OpenAI-compatible
    const res = await fetch(cfg.baseUrl || "https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${cfg.apiKey}`,
      },
      body: JSON.stringify({
        model: cfg.model || "gpt-4o-mini",
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: fullUserContent },
        ],
      }),
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`خطأ من API (${res.status}): ${errText.slice(0, 140)}`);
    }
    const data = await res.json();
    return data.choices?.[0]?.message?.content || "لم يصل رد نصي من النموذج.";
  }

  /* ---------------- Settings & Manual Activation ---------------- */
  function syncSettingsForm() {
    dom.apiModeSelect.value = state.apiSettings.mode;
    dom.proxyUrlInput.value = state.apiSettings.proxyUrl || "";
    dom.proxyTokenInput.value = state.apiSettings.proxyToken || "";
    dom.apiProviderSelect.value = state.apiSettings.provider || "gemini";
    dom.apiBaseUrlInput.value = state.apiSettings.baseUrl || "";
    dom.apiModelInput.value = state.apiSettings.model || "gemini-2.0-flash";
    dom.apiKeyInput.value = state.apiSettings.apiKey || "";
    updateApiFieldVisibility();
  }

  function updateApiFieldVisibility() {
    const mode = dom.apiModeSelect.value;
    dom.proxyFields.hidden = mode !== "proxy";
    dom.directFields.hidden = mode !== "direct";
  }

  async function handleSaveApiSettings() {
    state.apiSettings = {
      mode: dom.apiModeSelect.value,
      proxyUrl: dom.proxyUrlInput.value.trim(),
      proxyToken: dom.proxyTokenInput.value.trim(),
      provider: dom.apiProviderSelect.value,
      baseUrl: dom.apiBaseUrlInput.value.trim(),
      model: dom.apiModelInput.value.trim() || "gemini-2.0-flash",
      apiKey: dom.apiKeyInput.value.trim(),
    };
    await StudyStorage.saveSetting("apiSettings", state.apiSettings);
    renderWorkspace();
    closeModal("settingsModal");
    showToast("تم حفظ إعدادات الاتصال بنجاح.", "success");
  }

  async function handleActivateCode() {
    const code = dom.activationCodeInput.value.trim().toUpperCase();
    if (!code) {
      showToast("أدخل كود التفعيل أولاً.", "warning");
      return;
    }

    // Demo pattern validation (ready to be replaced by Backend POST /api/activate)
    const isValidPattern = /^SB-[A-Z0-9]{3,5}-[A-Z0-9]{3,5}-[A-Z0-9]{3,5}$/.test(code);
    if (!CONFIG.DEMO_CODES.has(code) && !isValidPattern) {
      showToast("كود التفعيل غير صالح. تحقق من الصيغة (مثال: SB-PRO-2026-DEMO).", "error");
      return;
    }

    state.subscription = {
      active: true,
      code,
      expiresAt: Date.now() + CONFIG.SUB_DAYS * 24 * 60 * 60 * 1000,
    };
    await StudyStorage.saveSetting("subscription", state.subscription);
    dom.activationCodeInput.value = "";
    renderPlanUI();
    closeModal("settingsModal");
    showToast("تم تفعيل اشتراك Pro بنجاح لمدة 30 يوماً (5,000 د.ع / شهر).", "success");
  }

  async function handleDeactivateCode() {
    state.subscription = { active: false, code: "", expiresAt: 0 };
    await StudyStorage.saveSetting("subscription", state.subscription);
    renderPlanUI();
    showToast("تم الرجوع إلى الباقة المجانية.", "info");
  }

  document.addEventListener("DOMContentLoaded", init);
})();
