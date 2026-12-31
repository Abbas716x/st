/**
 * Study-Bot — app.js
 * الوظيفة: العقل الرئيسي للتطبيق ويشمل:
 * 1) قراءة الملفات (PDF, TXT, MD, JSON, CSV) وفحص جودة الصفحات.
 * 2) بناء فهرس وكلمات مفتاحية تلقائياً لكل كتاب.
 * 3) الرد الذكي على جميع الأسئلة والترحيب والملخصات وأسئلة MCQ بنظام الدفعات (10+10).
 * 4) الربط المباشر بـ Google Gemini API باستخدام ترويسة x-goog-api-key واكتشاف النموذج المتاح تلقائياً.
 * 5) تسجيل أحداث الاستخدام عبر Firebase Analytics إن كان متاحاً.
 * (ملاحظة: تم إلغاء نظام الاشتراك والأكواد مؤقتاً حسب الطلب ليكون الاستخدام مفتوحاً بالكامل).
 */

(() => {
  "use strict";

  /* ---------------- 1) الإعدادات الثابتة للتطبيق ---------------- */
  const CONFIG = {
    LOW_TEXT_THRESHOLD: 30,  // أقل عدد حروف لاعتبار صفحة PDF مصورة أو ضعيفة النص
    MCQ_BATCH_SIZE: 10,      // حجم كل دفعة عند توليد أسئلة الاختيار من متعدد
    MAX_CONTEXT_CHARS: 18000, // الحد الأقصى لحجم النص المرسل للنموذج في الطلب الواحد
    GEMINI_FALLBACK_MODELS: [
      "gemini-3.8-flash",
      "gemini-3.6-flash",
      "gemini-3.5-flash",
      "gemini-2.5-flash",
    ],
  };

  // إعدادات API الافتراضية (مربوطة مؤقتاً بمفتاح الاختبار الذي زوّدنا به المستخدم)
  // ⚠️ تحذير أمني: لا تترك مفتاحاً حقيقياً في مستودع GitHub عام بعد انتهاء التجربة.
  const DEFAULT_API_SETTINGS = {
    mode: "direct", // "direct" | "proxy" | "local"
    proxyUrl: "",
    proxyToken: "",
    provider: "gemini",
    baseUrl: "https://api.openai.com/v1/chat/completions",
    model: "gemini-3.6-flash",
    apiKey: "AQ.Ab8RN6KNATjaXFIs3UC9hGGGdhROSs7QO5nngQKlOnizxrZHIg",
  };

  // كلمات توقف شائعة لتنظيف الكلمات المفتاحية عند البحث والفهرسة
  const ARABIC_STOPWORDS = new Set([
    "من", "إلى", "الى", "في", "على", "عن", "مع", "هذا", "هذه", "ذلك", "تلك",
    "الذي", "التي", "الذين", "ما", "ماذا", "كيف", "لماذا", "أين", "متى", "هل",
    "كان", "كانت", "يكون", "أن", "إن", "او", "أو", "ثم", "بل", "لكن", "لا",
    "لم", "لن", "قد", "هو", "هي", "هم", "نحن", "أنا", "أنت", "لي", "لك",
    "كل", "بعض", "غير", "بين", "عند", "بعد", "قبل", "خلال", "حول", "فقط",
    "شنو", "شلون", "اكو", "ممكن", "اريد", "اريدك", "الي", "الكتاب", "الملف",
    "the", "and", "for", "with", "that", "this", "from", "are", "was", "were",
  ]);

  /* ---------------- 2) حالة التشغيل الحالية ---------------- */
  const state = {
    books: [],
    activeBook: null,
    messages: [],
    apiSettings: { ...DEFAULT_API_SETTINGS },
    theme: "ultra-dark",
    isBusy: false,
  };

  const dom = {};

  /** الوظيفة: ربط جميع عناصر HTML بمتغيرات سريعة داخل كائن dom */
  function cacheDom() {
    const ids = [
      "sidebar", "sidebarBackdrop", "toggleSidebarBtn", "closeSidebarBtn",
      "sidebarUploadBtn", "booksCount", "booksList", "clearLibraryBtn",
      "themeToggleBtn", "themeLabel", "statusDot", "activeBookTitle",
      "sessionStatus", "bookInfoBtn", "settingsBtn", "progressBanner",
      "progressText", "progressCounter", "progressFill", "qualityBanner",
      "qualityText", "dismissQualityBtn", "chatContainer", "welcomeView",
      "dropZone", "messagesList", "quickPrompts", "chatForm", "fileInput",
      "attachBtn", "messageInput", "sendBtn", "settingsModal", "apiModeSelect",
      "proxyFields", "proxyUrlInput", "proxyTokenInput", "directFields",
      "apiProviderSelect", "baseUrlGroup", "apiBaseUrlInput", "apiModelInput",
      "apiKeyInput", "testApiBtn", "apiTestResult", "saveApiSettingsBtn",
      "bookInfoModal", "bookInfoTitle", "bookInfoBody", "toastContainer",
    ];
    ids.forEach((id) => {
      dom[id] = document.getElementById(id);
    });
  }

  /* ---------------- 3) دوال مساعدة عامة ---------------- */

  /** الوظيفة: تسجيل حدث في Firebase Analytics بأمان */
  function trackEvent(name, params = {}) {
    if (window.StudyFirebase && typeof window.StudyFirebase.track === "function") {
      window.StudyFirebase.track(name, params);
    }
  }

  /** الوظيفة: إنشاء معرف فريد للكتب والرسائل */
  function uid(prefix = "id") {
    return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  }

  /** الوظيفة: تحويل حجم الملف إلى صيغة مقروءة (KB/MB) */
  function formatBytes(bytes) {
    if (!bytes) return "0 KB";
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  /** الوظيفة: توحيد الحروف العربية (إزالة التشكيل والهمزات) لتحسين دقة البحث */
  function normalizeArabic(text) {
    return String(text || "")
      .toLowerCase()
      .replace(/[\u064B-\u065F\u0670]/g, "")
      .replace(/[أإآ]/g, "ا")
      .replace(/ة/g, "ه")
      .replace(/ى/g, "ي");
  }

  /** الوظيفة: تقطيع النص إلى كلمات مفيدة للبحث والفهرسة */
  function tokenize(text) {
    return normalizeArabic(text)
      .split(/[^\p{L}\p{N}]+/u)
      .filter((t) => t.length >= 2 && !ARABIC_STOPWORDS.has(t));
  }

  /** الوظيفة: حماية النصوص من حقن HTML عند عرض الرسائل */
  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  /** الوظيفة: تحويل تنسيق Markdown البسيط (عناوين، خط عريض، كود) إلى HTML */
  function renderMarkdownLight(raw) {
    let html = escapeHtml(raw);
    html = html.replace(/^###\s+(.+)$/gm, "<h4>$1</h4>");
    html = html.replace(/^##\s+(.+)$/gm, "<h4>$1</h4>");
    html = html.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
    html = html.replace(/`([^`]+)`/g, "<code>$1</code>");
    return html;
  }

  /** الوظيفة: إظهار إشعار أنيق أعلى الشاشة */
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

  /** الوظيفة: التحكم بشريط التقدم وعداد الصفحات/الدفعات */
  function setProgress(visible, text = "", percent = 0, counterText = "") {
    dom.progressBanner.hidden = !visible;
    if (!visible) return;
    dom.progressText.textContent = text;
    const pct = Math.min(100, Math.max(0, Math.round(percent)));
    dom.progressFill.style.width = `${pct}%`;
    dom.progressCounter.textContent = counterText || `${pct}%`;
  }

  /** الوظيفة: إظهار تنبيه الصفحات الفارغة أو المصورة مع ذكر أرقامها */
  function showQualityWarning(book) {
    if (!book) {
      dom.qualityBanner.hidden = true;
      return;
    }
    const parts = [];
    if (book.emptyPages?.length) parts.push(`صفحات فارغة: ${book.emptyPages.join("، ")}`);
    if (book.lowTextPages?.length) parts.push(`صفحات مصورة أو ضعيفة النص: ${book.lowTextPages.join("، ")}`);
    if (parts.length) {
      dom.qualityText.textContent =
        `تنبيه جودة الاستخراج — ${parts.join(" | ")}. قد لا تكون الإجابات دقيقة لهذه الصفحات بدون OCR.`;
      dom.qualityBanner.hidden = false;
    } else {
      dom.qualityBanner.hidden = true;
    }
  }

  /* ---------------- 4) تهيئة التطبيق عند فتح الصفحة ---------------- */
  async function init() {
    cacheDom();
    bindEvents();

    // تفعيل العامل الخلفي (Worker) لمكتبة PDF.js
    if (window.pdfjsLib) {
      window.pdfjsLib.GlobalWorkerOptions.workerSrc =
        "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
    }

    try {
      await StudyStorage.openDB();
      state.theme = await StudyStorage.getSetting("theme", "ultra-dark");

      const savedApi = await StudyStorage.getSetting("apiSettings", null);
      if (savedApi) {
        state.apiSettings = { ...DEFAULT_API_SETTINGS, ...savedApi };
        // ترقية تلقائية لأي نموذج قديم مرفوض مثل gemini-2.0-flash
        if (state.apiSettings.model === "gemini-2.0-flash") {
          state.apiSettings.model = DEFAULT_API_SETTINGS.model;
          await StudyStorage.saveSetting("apiSettings", state.apiSettings);
        }
        // إذا لم يكن هناك مفتاح محفوظ، نضع مفتاح التجربة الافتراضي
        if (!state.apiSettings.apiKey) {
          state.apiSettings.apiKey = DEFAULT_API_SETTINGS.apiKey;
          await StudyStorage.saveSetting("apiSettings", state.apiSettings);
        }
      } else {
        await StudyStorage.saveSetting("apiSettings", state.apiSettings);
      }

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
    renderLibrary();
    renderWorkspace();
  }

  /* ---------------- 5) ربط أحداث الأزرار والنماذج ---------------- */
  function bindEvents() {
    dom.toggleSidebarBtn.addEventListener("click", toggleSidebar);
    dom.closeSidebarBtn.addEventListener("click", closeMobileSidebar);
    dom.sidebarBackdrop.addEventListener("click", closeMobileSidebar);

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

    // السحب والإفلات لرفع الملفات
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

    dom.clearLibraryBtn.addEventListener("click", handleClearLibrary);
    dom.themeToggleBtn.addEventListener("click", async () => {
      state.theme = state.theme === "ultra-dark" ? "light" : "ultra-dark";
      applyTheme(state.theme);
      await StudyStorage.saveSetting("theme", state.theme);
      trackEvent("theme_changed", { theme: state.theme });
    });

    dom.dismissQualityBtn.addEventListener("click", () => {
      dom.qualityBanner.hidden = true;
    });

    dom.settingsBtn.addEventListener("click", () => openModal("settingsModal"));
    dom.bookInfoBtn.addEventListener("click", openBookInfoModal);

    document.querySelectorAll("[data-close-modal]").forEach((btn) => {
      btn.addEventListener("click", () => closeModal(btn.dataset.closeModal));
    });

    dom.apiModeSelect.addEventListener("change", updateApiFieldVisibility);
    dom.apiProviderSelect.addEventListener("change", () => {
      updateApiFieldVisibility();
      if (dom.apiProviderSelect.value === "gemini") {
        dom.apiModelInput.value = "gemini-3.6-flash";
      } else {
        dom.apiModelInput.value = "gpt-4o-mini";
      }
    });
    dom.testApiBtn.addEventListener("click", handleTestApiConnection);
    dom.saveApiSettingsBtn.addEventListener("click", handleSaveApiSettings);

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

    dom.quickPrompts.addEventListener("click", (e) => {
      const chip = e.target.closest(".chip");
      if (!chip) return;
      dom.messageInput.value = chip.dataset.prompt;
      autoResizeTextarea();
      handleSendMessage();
    });
  }

  /** الوظيفة: تعديل ارتفاع حقل الكتابة تلقائياً عند إضافة أسطر جديدة */
  function autoResizeTextarea() {
    dom.messageInput.style.height = "auto";
    dom.messageInput.style.height = `${Math.min(dom.messageInput.scrollHeight, 150)}px`;
  }

  /* ---------------- 6) تحديث الواجهة (الثيم، المكتبة، المحادثة) ---------------- */

  /** الوظيفة: تطبيق الثيم المختار على كامل الصفحة */
  function applyTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);
    dom.themeLabel.textContent = theme === "ultra-dark" ? "الوضع الفاتح" : "الوضع الأسود";
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.setAttribute("content", theme === "ultra-dark" ? "#030306" : "#eef2ff");
  }

  /** الوظيفة: فتح وإغلاق القائمة الجانبية حسب حجم الشاشة */
  function toggleSidebar() {
    if (window.innerWidth <= 820) {
      const isOpen = dom.sidebar.classList.toggle("open");
      dom.sidebar.classList.remove("collapsed");
      dom.sidebarBackdrop.classList.toggle("visible", isOpen);
    } else {
      dom.sidebar.classList.toggle("collapsed");
    }
  }

  /** الوظيفة: إغلاق القائمة الجانبية على الموبايل */
  function closeMobileSidebar() {
    if (window.innerWidth <= 820) {
      dom.sidebar.classList.remove("open");
      dom.sidebarBackdrop.classList.remove("visible");
    }
  }

  /** الوظيفة: فتح نافذة منبثقة */
  function openModal(id) {
    const modal = document.getElementById(id);
    if (modal) modal.hidden = false;
  }

  /** الوظيفة: إغلاق نافذة منبثقة */
  function closeModal(id) {
    const modal = document.getElementById(id);
    if (modal) modal.hidden = true;
  }

  /** الوظيفة: رسم قائمة الكتب المحفوظة في الشريط الجانبي */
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
            <button class="book-delete-btn" type="button" data-delete-id="${escapeHtml(book.id)}" title="حذف الكتاب">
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

  /** الوظيفة: تحديث الشريط العلوي ومساحة العمل بناءً على الكتاب النشط */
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
        ? `API مباشر (${state.apiSettings.model})`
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

  /** الوظيفة: عرض جميع رسائل المحادثة مع أزرار النسخ السريعة */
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
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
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

  /* ---------------- 7) رفع الملفات واستخراج النصوص ---------------- */

  /** الوظيفة: استقبال الملف المرفوع والتحقق من صيغته واستخراجه وحفظه */
  async function handleFileUpload(file) {
    if (state.isBusy) {
      showToast("يرجى الانتظار حتى تكتمل العملية الحالية.", "warning");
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
      if (ext === "pdf") extracted = await extractPdf(file);
      else if (ext === "json") extracted = await extractJson(file);
      else if (ext === "csv") extracted = await extractCsv(file);
      else extracted = await extractTextFile(file);

      setProgress(true, "جاري تحليل المحتوى وبناء الفهرس المرجعي...", 92, "تحليل");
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
      trackEvent("book_uploaded", { file_type: ext, page_count: book.pageCount });
      showToast(`تم رفع وتحليل "${book.name}" بنجاح.`, "success");
    } catch (err) {
      console.error(err);
      showToast(err.message || "حدث خطأ أثناء قراءة الملف.", "error", 5000);
      trackEvent("upload_error", { message: String(err.message || err) });
    } finally {
      state.isBusy = false;
      setProgress(false);
    }
  }

  /** الوظيفة: استخراج النص من ملفات PDF صفحة بصفحة وفحص الصفحات الفارغة والمصورة */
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

      if (!text.length) emptyPages.push(i);
      else if (text.length < CONFIG.LOW_TEXT_THRESHOLD) lowTextPages.push(i);

      setProgress(true, "جاري استخراج نصوص PDF...", 10 + (i / total) * 76, `صفحة ${i} / ${total}`);
    }

    return { pages, emptyPages, lowTextPages };
  }

  /** الوظيفة: تقطيع ملفات TXT أو MD إلى مقاطع متساوية قابلة للبحث */
  async function extractTextFile(file) {
    const clean = (await file.text()).trim();
    if (!clean) return { pages: [{ pageNumber: 1, text: "" }], emptyPages: [1], lowTextPages: [] };
    const chunkSize = 2400;
    const pages = [];
    for (let i = 0; i < clean.length; i += chunkSize) {
      pages.push({ pageNumber: pages.length + 1, text: clean.slice(i, i + chunkSize).trim() });
    }
    return { pages, emptyPages: [], lowTextPages: [] };
  }

  /** الوظيفة: قراءة وتحسين تنسيق ملفات JSON */
  async function extractJson(file) {
    const raw = await file.text();
    let formatted = raw;
    try { formatted = JSON.stringify(JSON.parse(raw), null, 2); } catch {}
    return extractTextFile(new File([formatted], file.name, { type: "text/plain" }));
  }

  /** الوظيفة: تحويل صفوف CSV إلى سجلات نصية واضحة مربوطة بأسماء الأعمدة */
  async function extractCsv(file) {
    const lines = (await file.text()).split(/\r?\n/).filter((l) => l.trim());
    if (!lines.length) return { pages: [{ pageNumber: 1, text: "" }], emptyPages: [1], lowTextPages: [] };
    const headers = lines[0].split(",").map((h) => h.trim());
    const rows = lines.slice(1).map((line, idx) => {
      const cols = line.split(",");
      return `سجل ${idx + 1}: ${headers.map((h, i) => `${h}: ${(cols[i] || "").trim()}`).join(" | ")}`;
    });
    const pages = [];
    for (let i = 0; i < rows.length; i += 25) {
      pages.push({ pageNumber: pages.length + 1, text: rows.slice(i, i + 25).join("\n") });
    }
    return { pages: pages.length ? pages : [{ pageNumber: 1, text: lines[0] }], emptyPages: [], lowTextPages: [] };
  }

  /* ---------------- 8) التحليل التلقائي وبناء الفهرس ---------------- */

  /** الوظيفة: استخراج إحصائيات الكتاب وأبرز الكلمات المفتاحية ومقتطفات البداية */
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
      if (p.text.length >= 40) previewLines.push(`ص ${p.pageNumber}: ${p.text.slice(0, 140)}...`);
      if (previewLines.length >= 4) break;
    }

    return { wordCount: tokens.length, topKeywords, summaryPreview: previewLines.join("\n") };
  }

  /** الوظيفة: إنشاء رسالة الترحيب والتحليل التلقائي بعد رفع أي كتاب */
  function buildAutoAnalysisMessage(book) {
    const issues = [];
    if (book.emptyPages.length) issues.push(`صفحات فارغة: ${book.emptyPages.join("، ")}`);
    if (book.lowTextPages.length) issues.push(`صفحات مصورة/ضعيفة النص: ${book.lowTextPages.join("، ")}`);

    const readable = Math.max(0, book.pageCount - book.emptyPages.length - book.lowTextPages.length);
    const kwText = book.analysis.topKeywords.slice(0, 8).join("، ") || "غير كافية";

    return {
      id: uid("msg"),
      role: "assistant",
      timestamp: Date.now(),
      content: [
        `### تم تحليل الكتاب وتجهيز الذاكرة المرجعية ✅`,
        `**الملف:** ${book.name}`,
        `**عدد الصفحات/الأقسام:** ${book.pageCount} (المقروءة بوضوح: ${readable})`,
        `**إجمالي الكلمات المفهرسة:** ${book.wordCount.toLocaleString("en")}`,
        `**أبرز المحاور/الكلمات المفتاحية:** ${kwText}`,
        issues.length ? `**تنبيه الجودة:** ${issues.join(" | ")}` : `**حالة النص:** ممتازة وجاهزة للبحث والتلخيص.`,
        `\nاسألني أي سؤال عن هذا الكتاب، أو اطلب تلخيص نطاق صفحات، أو **20 سؤال MCQ** (تُولّد تلقائياً على دفعتين 10+10).`,
      ].join("\n"),
      pages: [],
    };
  }

  /* ---------------- 9) إدارة المكتبة (تبديل، حذف، مسح) ---------------- */

  /** الوظيفة: التبديل إلى كتاب محدد واسترجاع محادثته المحفوظة */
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

  /** الوظيفة: حذف كتاب واحد ومحادثته */
  async function handleDeleteBook(bookId) {
    const target = state.books.find((b) => b.id === bookId);
    if (!target || !confirm(`هل تريد حذف "${target.name}" مع سجل المحادثة الخاص به؟`)) return;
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

  /** الوظيفة: مسح المكتبة بالكامل */
  async function handleClearLibrary() {
    if (!state.books.length || !confirm("هل أنت متأكد من مسح المكتبة بالكامل مع جميع المحادثات؟")) return;
    await StudyStorage.clearLibrary();
    state.books = [];
    state.activeBook = null;
    state.messages = [];
    await StudyStorage.saveSetting("activeBookId", null);
    renderLibrary();
    renderWorkspace();
    showToast("تم مسح المكتبة بالكامل.", "success");
  }

  /** الوظيفة: عرض نافذة تفاصيل الكتاب والكلمات المفتاحية */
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

  /* ---------------- 10) البحث داخل الكتاب وتجميع السياق ---------------- */

  /** الوظيفة: استخراج نطاق صفحات إن كتبه المستخدم (مثلاً: من صفحة 1 إلى 5) */
  function parsePageRange(query, maxPage) {
    const m = query.match(/(?:من\s*)?(?:صفح[ةه]|ص)\s*(\d+)\s*(?:إلى|الى|حتى|-|–)\s*(?:صفح[ةه]|ص)?\s*(\d+)/i);
    if (!m) return null;
    const start = Math.max(1, parseInt(m[1], 10));
    const end = Math.min(maxPage, parseInt(m[2], 10));
    return start <= end ? { start, end } : null;
  }

  /** الوظيفة: جلب أكثر الصفحات ارتباطاً بسؤال المستخدم لإرسالها للذكاء الاصطناعي */
  function retrieveRelevantPages(query, book, maxChars = CONFIG.MAX_CONTEXT_CHARS) {
    const readable = book.pages.filter((p) => p.text.length > 0);
    const range = parsePageRange(query, book.pageCount);
    if (range) {
      return packPages(readable.filter((p) => p.pageNumber >= range.start && p.pageNumber <= range.end), maxChars);
    }

    const qTokens = tokenize(query);
    if (!qTokens.length) {
      return packPages(sampleSpreadPages(readable, 10), maxChars);
    }

    const scored = readable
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
    // إذا لم يجد تطابقاً حرفياً، نرسل عينة موزعة من الكتاب ليتمكن النموذج من الإجابة بمرونة
    return hits.length
      ? packPages(hits.slice(0, 10), maxChars)
      : packPages(sampleSpreadPages(readable, 8), maxChars);
  }

  /** الوظيفة: اختيار صفحات موزعة على طول الكتاب للأسئلة العامة والتلخيص */
  function sampleSpreadPages(pages, count) {
    if (pages.length <= count) return pages;
    const out = [];
    const step = (pages.length - 1) / (count - 1);
    for (let i = 0; i < count; i++) out.push(pages[Math.round(i * step)]);
    return out;
  }

  /** الوظيفة: تجميع الصفحات المختارة في نص واحد منظم بأرقام الصفحات */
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

  /** الوظيفة: اكتشاف ما إذا كان المستخدم يطلب أسئلة MCQ وتحديد عددها */
  function detectMcqRequest(query) {
    if (!/mcq|اختيار\s*من\s*متعدد|اسئل[ةه]|أسئل[ةه]|كويز|اختبار/i.test(query)) return 0;
    const m = query.match(/(\d+)/);
    return Math.min(40, Math.max(1, m ? parseInt(m[1], 10) : 10));
  }

  /** الوظيفة: التحقق من رسائل الترحيب اليومية للرد عليها بلطف */
  function isGreeting(text) {
    return /^(هلو|هلا|مرحبا|مرحباً|السلام عليكم|سلام|اهلا|أهلاً|صباح الخير|مساء الخير|hi|hello)[\s!؟.،]*$/i.test(
      text.trim()
    );
  }

  /* ---------------- 11) إرسال الرسائل والدفعات التلقائية ---------------- */

  /** الوظيفة: استقبال سؤال المستخدم وإرساله وتحديث المحادثة المحفوظة */
  async function handleSendMessage() {
    const prompt = dom.messageInput.value.trim();
    if (!prompt || state.isBusy) return;

    if (!state.activeBook) {
      showToast("ارفع كتاباً أولاً حتى أتمكن من مساعدتك.", "warning");
      return;
    }

    dom.messageInput.value = "";
    autoResizeTextarea();

    state.messages.push({ id: uid("msg"), role: "user", content: prompt, timestamp: Date.now() });
    renderMessages();
    await StudyStorage.saveChat(state.activeBook.id, state.messages);

    state.isBusy = true;
    dom.sendBtn.disabled = true;

    try {
      let reply;
      const mcqCount = detectMcqRequest(prompt);

      if (isGreeting(prompt)) {
        reply = {
          content:
            `أهلاً بك! أنا **Study-Bot**، وجاهز أجاوبك على أي سؤال يخص كتاب **"${state.activeBook.name}"** (${state.activeBook.pageCount} صفحة).\n` +
            `تگدر تسألني عن أي موضوع أو فصل، تطلب تلخيص صفحات محددة، أو توليد **20 سؤال MCQ** مع الإجابات.`,
          pages: [],
        };
      } else if (mcqCount > CONFIG.MCQ_BATCH_SIZE) {
        reply = await runBatchedMcq(prompt, mcqCount);
        trackEvent("batch_mcq_generated", { count: mcqCount });
      } else {
        setProgress(true, "جاري تحليل السؤال والبحث داخل الكتاب...", 50, "معالجة");
        reply = await generateAnswer(prompt);
      }

      state.messages.push({
        id: uid("msg"),
        role: "assistant",
        content: reply.content,
        pages: reply.pages || [],
        timestamp: Date.now(),
      });
      await StudyStorage.saveChat(state.activeBook.id, state.messages);
      trackEvent("chat_message_sent", { mode: state.apiSettings.mode });
      renderMessages();
    } catch (err) {
      console.error(err);
      showToast(err.message || "حدث خطأ أثناء الاتصال بالنموذج.", "error", 5500);
      state.messages.push({
        id: uid("msg"),
        role: "assistant",
        content:
          `تعذر إتمام الطلب:\n${err.message || "خطأ غير متوقع."}\n\n` +
          `اضغط زر **الإعدادات** ثم **اختبار المفتاح وجلب النماذج المتاحة** للتأكد من أن المفتاح والنموذج متوافقان.`,
        timestamp: Date.now(),
      });
      await StudyStorage.saveChat(state.activeBook.id, state.messages);
      trackEvent("api_error", { message: String(err.message || err).slice(0, 120) });
      renderMessages();
    } finally {
      state.isBusy = false;
      dom.sendBtn.disabled = false;
      setProgress(false);
    }
  }

  /** الوظيفة: تقسيم طلبات الأسئلة الكبيرة (مثل 20 MCQ) إلى دفعات 10+10 ودمجها */
  async function runBatchedMcq(originalPrompt, totalCount) {
    const batchSize = CONFIG.MCQ_BATCH_SIZE;
    const batches = Math.ceil(totalCount / batchSize);
    const mergedParts = [];
    const usedPages = new Set();
    const readablePages = state.activeBook.pages.filter((p) => p.text.length >= 25);

    for (let b = 0; b < batches; b++) {
      const startNum = b * batchSize + 1;
      const countInBatch = Math.min(batchSize, totalCount - b * batchSize);
      setProgress(true, `توليد أسئلة MCQ (${countInBatch} سؤال)...`, ((b + 0.5) / batches) * 100, `دفعة ${b + 1} / ${batches}`);

      const sliceSize = Math.max(1, Math.ceil(readablePages.length / batches));
      const slicePages = readablePages.slice(b * sliceSize, (b + 1) * sliceSize);
      const packed = packPages(slicePages.length ? slicePages : readablePages, CONFIG.MAX_CONTEXT_CHARS);
      packed.pages.forEach((p) => usedPages.add(p));

      const batchPrompt =
        `ولّد ${countInBatch} سؤال اختيار من متعدد (MCQ) مرقمة من ${startNum} إلى ${startNum + countInBatch - 1} حصراً من النص المرفق.\n` +
        `لكل سؤال أعطِ 4 خيارات (أ، ب، ج، د)، ثم اكتب الإجابة الصحيحة ورقم الصفحة إن وجد.\nطلب المستخدم: ${originalPrompt}`;

      const text =
        state.apiSettings.mode === "local"
          ? localGenerateMcqBatch(slicePages.length ? slicePages : readablePages, startNum, countInBatch)
          : await callRemoteAI(batchPrompt, packed.text, state.activeBook.name);

      mergedParts.push(`### الدفعة ${b + 1} (الأسئلة ${startNum}–${startNum + countInBatch - 1})\n${text}`);
    }

    return {
      content: `### تم توليد ${totalCount} سؤال MCQ بنجاح (${batches} دفعات متتالية)\n\n${mergedParts.join("\n\n")}`,
      pages: [...usedPages].sort((a, b) => a - b),
    };
  }

  /** الوظيفة: توليد الإجابة إما من الوضع المحلي أو من API/Proxy */
  async function generateAnswer(prompt) {
    const context = retrieveRelevantPages(prompt, state.activeBook);
    if (state.apiSettings.mode === "local") {
      return localFallbackAnswer(prompt, context);
    }
    const text = await callRemoteAI(prompt, context.text, state.activeBook.name);
    return { content: text, pages: context.pages };
  }

  /* ---------------- 12) الوضع المحلي الاحتياطي (بدون API) ---------------- */

  /** الوظيفة: إجابة سريعة محلية من محتوى الكتاب عند اختيار الوضع المحلي */
  function localFallbackAnswer(prompt, context) {
    const mcqCount = detectMcqRequest(prompt);
    if (mcqCount > 0) {
      const readable = state.activeBook.pages.filter((p) => p.text.length >= 25);
      return {
        content: localGenerateMcqBatch(readable, 1, Math.min(mcqCount, CONFIG.MCQ_BATCH_SIZE)),
        pages: readable.slice(0, 6).map((p) => p.pageNumber),
      };
    }

    const lines = (context.text || state.activeBook.analysis.summaryPreview)
      .split("\n")
      .filter((l) => l.trim())
      .slice(0, 9)
      .join("\n");

    return {
      content: `### مقتطفات مرتبطة من الكتاب (الوضع المحلي)\n${lines}\n\n*ملاحظة:* فعّل وضع API مباشر من الإعدادات للحصول على شرح وتفاعل كامل.`,
      pages: context.pages,
    };
  }

  /** الوظيفة: توليد أسئلة MCQ محلياً من جمل الكتاب */
  function localGenerateMcqBatch(pages, startNum, count) {
    const sentences = [];
    for (const p of pages) {
      p.text
        .split(/[.!؟\n]+/)
        .map((s) => s.trim())
        .filter((s) => s.length >= 35 && s.length <= 180)
        .forEach((s) => sentences.push({ pageNumber: p.pageNumber, text: s }));
    }
    if (!sentences.length) return "لا توجد جمل نصية كافية لتوليد أسئلة اختيار من متعدد.";

    const keywords = state.activeBook.analysis.topKeywords.length
      ? state.activeBook.analysis.topKeywords
      : ["المفهوم", "القاعدة", "العنصر", "العملية"];

    const questions = [];
    const answers = [];
    for (let i = 0; i < count; i++) {
      const src = sentences[i % sentences.length];
      const correct = tokenize(src.text).find((w) => w.length >= 3) || keywords[i % keywords.length];
      const distractors = keywords.filter((k) => k !== correct).slice(0, 3);
      while (distractors.length < 3) distractors.push(`خيار ${distractors.length + 1}`);
      const masked = src.text.replace(new RegExp(correct, "i"), "________");
      const options = [correct, ...distractors];
      const shift = i % 4;
      const rotated = options.map((_, idx) => options[(idx - shift + 4) % 4]);
      const qNum = startNum + i;
      questions.push(
        `**س${qNum} (ص ${src.pageNumber}):** أكمل العبارة: «${masked}»\n` +
          `أ) ${rotated[0]}  |  ب) ${rotated[1]}  |  ج) ${rotated[2]}  |  د) ${rotated[3]}`
      );
      answers.push(`س${qNum}: **${["أ", "ب", "ج", "د"][shift]}** (${correct})`);
    }
    return `${questions.join("\n\n")}\n\n**مفتاح الإجابات:**\n${answers.join(" • ")}`;
  }

  /* ---------------- 13) الاتصال بـ Gemini API / OpenAI / Proxy ---------------- */

  /** الوظيفة: جلب قائمة نماذج Gemini المتاحة للمفتاح باستخدام ترويسة x-goog-api-key */
  async function fetchAvailableGeminiModels(apiKey) {
    const res = await fetch("https://generativelanguage.googleapis.com/v1beta/models", {
      method: "GET",
      headers: { "x-goog-api-key": apiKey },
    });
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`فشل التحقق من المفتاح (${res.status}): ${body.slice(0, 180)}`);
    }
    const data = await res.json();
    return (data.models || [])
      .filter((m) => (m.supportedGenerationMethods || []).includes("generateContent"))
      .map((m) => String(m.name || "").replace(/^models\//, ""))
      .filter(Boolean);
  }

  /** الوظيفة: إرسال طلب واحد إلى نموذج Gemini محدد */
  async function invokeGeminiModel(model, apiKey, systemPrompt, userContent) {
    const cleanModel = String(model).replace(/^models\//, "").trim();
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cleanModel)}:generateContent`;

    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: "user", parts: [{ text: userContent }] }],
      }),
    });

    if (!res.ok) {
      const errText = await res.text();
      const err = new Error(`خطأ من Gemini API (${res.status}): ${errText.slice(0, 220)}`);
      err.status = res.status;
      throw err;
    }

    const data = await res.json();
    return data.candidates?.[0]?.content?.parts?.[0]?.text || "لم يصل رد نصي من النموذج.";
  }

  /** الوظيفة: توجيه الطلب إلى Proxy أو Gemini (مع تبديل تلقائي عند 404) أو OpenAI */
  async function callRemoteAI(userPrompt, contextText, bookName) {
    const systemPrompt =
      `أنت Study-Bot، مساعد دراسي عربي ودود ودقيق.\n` +
      `أجب على جميع أسئلة المستخدم المتعلقة بالكتاب النشط "${bookName}" اعتماداً أساسياً على المقتطفات المرفقة.\n` +
      `اذكر أرقام الصفحات كلما توفرت، ونظّم إجابتك بوضوح.\n` +
      `إذا سأل المستخدم عن معلومة غير مذكورة إطلاقاً في المقتطفات، صرّح بوضوح أن المعلومة غير واردة في الجزء المقروء من الكتاب.`;

    const fullUserContent = `مقتطفات من كتاب "${bookName}":\n${contextText}\n\n---\nسؤال المستخدم:\n${userPrompt}`;
    const cfg = state.apiSettings;

    // 1) وضع Proxy الآمن
    if (cfg.mode === "proxy") {
      if (!cfg.proxyUrl) throw new Error("يرجى إدخال رابط الخادم (Proxy URL) في الإعدادات.");
      const headers = { "Content-Type": "application/json" };
      if (cfg.proxyToken) headers.Authorization = `Bearer ${cfg.proxyToken}`;
      const res = await fetch(cfg.proxyUrl, {
        method: "POST",
        headers,
        body: JSON.stringify({ systemPrompt, prompt: userPrompt, context: contextText, bookName, model: cfg.model }),
      });
      if (!res.ok) throw new Error(`رفض الخادم الطلب (${res.status}).`);
      const data = await res.json();
      return data.reply || data.text || data.content || JSON.stringify(data);
    }

    if (!cfg.apiKey) throw new Error("يرجى إدخال مفتاح API في الإعدادات أو التبديل إلى الوضع المحلي.");

    // 2) وضع Gemini المباشر مع حماية من خطأ 404 وتبديل تلقائي للنموذج المتاح
    if (cfg.provider === "gemini") {
      const candidates = [...new Set([cfg.model, ...CONFIG.GEMINI_FALLBACK_MODELS].filter(Boolean))];
      let lastErr = null;

      for (const candidate of candidates) {
        try {
          const text = await invokeGeminiModel(candidate, cfg.apiKey, systemPrompt, fullUserContent);
          if (candidate !== state.apiSettings.model) {
            state.apiSettings.model = candidate;
            await StudyStorage.saveSetting("apiSettings", state.apiSettings);
            syncSettingsForm();
            renderWorkspace();
          }
          return text;
        } catch (err) {
          lastErr = err;
          if (err.status !== 404) break;
        }
      }

      // محاولة أخيرة عبر جلب قائمة النماذج الفعلية المتاحة للمفتاح
      if (lastErr?.status === 404) {
        const available = await fetchAvailableGeminiModels(cfg.apiKey);
        const preferred =
          available.find((m) => /flash/i.test(m) && !/lite|preview/i.test(m)) ||
          available.find((m) => /flash/i.test(m)) ||
          available[0];
        if (preferred) {
          const text = await invokeGeminiModel(preferred, cfg.apiKey, systemPrompt, fullUserContent);
          state.apiSettings.model = preferred;
          await StudyStorage.saveSetting("apiSettings", state.apiSettings);
          syncSettingsForm();
          renderWorkspace();
          return text;
        }
      }

      if (lastErr?.status === 401 && cfg.apiKey.startsWith("AQ.")) {
        throw new Error(
          "المفتاح من نوع AQ. رُفض من المتصفح (401 ACCESS_TOKEN_TYPE_UNSUPPORTED). " +
            "جرّب توليد مفتاح قياسي يبدأ بـ AIza من Google Cloud / AI Studio أو الربط عبر خادم Proxy."
        );
      }
      throw lastErr || new Error("تعذر الاتصال بـ Gemini API.");
    }

    // 3) وضع OpenAI المتوافق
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
      throw new Error(`خطأ من API (${res.status}): ${errText.slice(0, 180)}`);
    }
    const data = await res.json();
    return data.choices?.[0]?.message?.content || "لم يصل رد نصي من النموذج.";
  }

  /* ---------------- 14) إدارة نافذة الإعدادات واختبار المفتاح ---------------- */

  /** الوظيفة: مزامنة قيم الإعدادات المحفوظة مع حقول النافذة */
  function syncSettingsForm() {
    dom.apiModeSelect.value = state.apiSettings.mode;
    dom.proxyUrlInput.value = state.apiSettings.proxyUrl || "";
    dom.proxyTokenInput.value = state.apiSettings.proxyToken || "";
    dom.apiProviderSelect.value = state.apiSettings.provider || "gemini";
    dom.apiBaseUrlInput.value = state.apiSettings.baseUrl || "";
    dom.apiModelInput.value = state.apiSettings.model || DEFAULT_API_SETTINGS.model;
    dom.apiKeyInput.value = state.apiSettings.apiKey || "";
    updateApiFieldVisibility();
  }

  /** الوظيفة: إظهار الحقول المناسبة فقط حسب الوضع والمزود المختار */
  function updateApiFieldVisibility() {
    const mode = dom.apiModeSelect.value;
    const provider = dom.apiProviderSelect.value;
    dom.proxyFields.hidden = mode !== "proxy";
    dom.directFields.hidden = mode !== "direct";
    dom.baseUrlGroup.hidden = provider === "gemini";
  }

  /** الوظيفة: اختبار مفتاح Gemini وجلب النماذج المتاحة فعلياً لحساب المستخدم */
  async function handleTestApiConnection() {
    const apiKey = dom.apiKeyInput.value.trim();
    const provider = dom.apiProviderSelect.value;
    dom.apiTestResult.hidden = false;
    dom.apiTestResult.className = "test-result";
    dom.apiTestResult.textContent = "جاري فحص المفتاح والاتصال...";

    if (!apiKey) {
      dom.apiTestResult.classList.add("err");
      dom.apiTestResult.textContent = "أدخل مفتاح API أولاً.";
      return;
    }

    if (provider !== "gemini") {
      dom.apiTestResult.textContent = "اختبار النماذج التلقائي مدعوم حالياً لمزود Gemini. احفظ الإعدادات وجرّب إرسال سؤال.";
      return;
    }

    try {
      const models = await fetchAvailableGeminiModels(apiKey);
      if (!models.length) throw new Error("المفتاح صحيح لكن لا توجد نماذج متاحة.");
      const best = models.find((m) => /flash/i.test(m)) || models[0];
      dom.apiModelInput.value = best;
      const listEl = document.getElementById("geminiModelsList");
      if (listEl) {
        listEl.innerHTML = models.slice(0, 15).map((m) => `<option value="${escapeHtml(m)}"></option>`).join("");
      }
      dom.apiTestResult.classList.add("ok");
      dom.apiTestResult.textContent = `الاتصال ناجح ✓ تم اختيار النموذج المتاح: ${best}`;
    } catch (err) {
      dom.apiTestResult.classList.add("err");
      dom.apiTestResult.textContent = err.message;
    }
  }

  /** الوظيفة: حفظ إعدادات الاتصال الجديدة داخل IndexedDB */
  async function handleSaveApiSettings() {
    state.apiSettings = {
      mode: dom.apiModeSelect.value,
      proxyUrl: dom.proxyUrlInput.value.trim(),
      proxyToken: dom.proxyTokenInput.value.trim(),
      provider: dom.apiProviderSelect.value,
      baseUrl: dom.apiBaseUrlInput.value.trim(),
      model: dom.apiModelInput.value.trim() || DEFAULT_API_SETTINGS.model,
      apiKey: dom.apiKeyInput.value.trim(),
    };
    await StudyStorage.saveSetting("apiSettings", state.apiSettings);
    renderWorkspace();
    closeModal("settingsModal");
    showToast("تم حفظ إعدادات الاتصال بنجاح.", "success");
  }

  document.addEventListener("DOMContentLoaded", init);
})();
