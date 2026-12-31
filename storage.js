/**
 * Study-Bot — storage.js
 * الوظيفة: طبقة التخزين المحلي باستخدام IndexedDB لحفظ الكتب والملفات،
 * وسجل المحادثات المستقل لكل كتاب، وإعدادات الاتصال دون ضياع عند إعادة التحميل.
 */

const StudyStorage = (() => {
  const DB_NAME = "StudyBotDB";
  const DB_VERSION = 1;
  const STORES = {
    BOOKS: "books",       // جدول الكتب المرفوعة وتحليلاتها
    CHATS: "chats",       // جدول المحادثات المرتبط كل سجل فيه بمعرف الكتاب
    SETTINGS: "settings", // جدول إعدادات التطبيق (الثيم، API، آخر كتاب نشط)
  };

  let dbInstance = null;

  /** الوظيفة: فتح قاعدة البيانات أو إنشاؤها أول مرة */
  function openDB() {
    if (dbInstance) return Promise.resolve(dbInstance);

    return new Promise((resolve, reject) => {
      if (!("indexedDB" in window)) {
        reject(new Error("المتصفح لا يدعم IndexedDB لحفظ الكتب والذاكرة."));
        return;
      }

      const request = indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = (event) => {
        const db = event.target.result;

        if (!db.objectStoreNames.contains(STORES.BOOKS)) {
          const bookStore = db.createObjectStore(STORES.BOOKS, { keyPath: "id" });
          bookStore.createIndex("updatedAt", "updatedAt", { unique: false });
        }

        if (!db.objectStoreNames.contains(STORES.CHATS)) {
          db.createObjectStore(STORES.CHATS, { keyPath: "bookId" });
        }

        if (!db.objectStoreNames.contains(STORES.SETTINGS)) {
          db.createObjectStore(STORES.SETTINGS, { keyPath: "key" });
        }
      };

      request.onsuccess = (event) => {
        dbInstance = event.target.result;
        resolve(dbInstance);
      };

      request.onerror = () => {
        reject(request.error || new Error("تعذر فتح قاعدة البيانات المحلية."));
      };
    });
  }

  /** الوظيفة: دالة مساعدة لتنفيذ أي عملية قراءة أو كتابة على جدول محدد */
  function runTx(storeName, mode, operation) {
    return openDB().then(
      (db) =>
        new Promise((resolve, reject) => {
          const tx = db.transaction(storeName, mode);
          const store = tx.objectStore(storeName);
          let request;

          try {
            request = operation(store);
          } catch (err) {
            reject(err);
            return;
          }

          if (request && typeof request === "object" && "onsuccess" in request) {
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
          } else {
            tx.oncomplete = () => resolve();
          }

          tx.onerror = () => reject(tx.error || new Error("فشل تنفيذ عملية التخزين."));
        })
    );
  }

  /* ---------------- إدارة الكتب ---------------- */

  /** الوظيفة: حفظ كتاب جديد أو تحديث كتاب موجود */
  function saveBook(bookRecord) {
    const record = {
      ...bookRecord,
      updatedAt: Date.now(),
      createdAt: bookRecord.createdAt || Date.now(),
    };
    return runTx(STORES.BOOKS, "readwrite", (store) => store.put(record)).then(() => record);
  }

  /** الوظيفة: جلب بيانات كتاب واحد باستخدام معرفه */
  function getBook(bookId) {
    return runTx(STORES.BOOKS, "readonly", (store) => store.get(bookId));
  }

  /** الوظيفة: جلب جميع الكتب مرتبة من الأحدث إلى الأقدم */
  function getAllBooks() {
    return runTx(STORES.BOOKS, "readonly", (store) => store.getAll()).then((books) =>
      (books || []).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    );
  }

  /** الوظيفة: حذف كتاب محدد مع حذف سجل محادثته المرتبط به */
  function deleteBook(bookId) {
    return openDB().then(
      (db) =>
        new Promise((resolve, reject) => {
          const tx = db.transaction([STORES.BOOKS, STORES.CHATS], "readwrite");
          tx.objectStore(STORES.BOOKS).delete(bookId);
          tx.objectStore(STORES.CHATS).delete(bookId);
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => reject(tx.error || new Error("تعذر حذف الكتاب."));
        })
    );
  }

  /** الوظيفة: مسح المكتبة بالكامل مع جميع المحادثات */
  function clearLibrary() {
    return openDB().then(
      (db) =>
        new Promise((resolve, reject) => {
          const tx = db.transaction([STORES.BOOKS, STORES.CHATS], "readwrite");
          tx.objectStore(STORES.BOOKS).clear();
          tx.objectStore(STORES.CHATS).clear();
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => reject(tx.error || new Error("تعذر مسح المكتبة."));
        })
    );
  }

  /* ---------------- إدارة ذاكرة المحادثة لكل كتاب ---------------- */

  /** الوظيفة: حفظ رسائل المحادثة الخاصة بكتاب محدد */
  function saveChat(bookId, messages) {
    if (!bookId) return Promise.resolve();
    const record = {
      bookId,
      messages: Array.isArray(messages) ? messages : [],
      updatedAt: Date.now(),
    };
    return runTx(STORES.CHATS, "readwrite", (store) => store.put(record));
  }

  /** الوظيفة: استرجاع سجل المحادثة الخاص بكتاب محدد */
  function getChat(bookId) {
    if (!bookId) return Promise.resolve([]);
    return runTx(STORES.CHATS, "readonly", (store) => store.get(bookId)).then(
      (record) => (record && Array.isArray(record.messages) ? record.messages : [])
    );
  }

  /* ---------------- إدارة الإعدادات ---------------- */

  /** الوظيفة: حفظ إعداد معين (مثل apiSettings أو theme) */
  function saveSetting(key, value) {
    return runTx(STORES.SETTINGS, "readwrite", (store) => store.put({ key, value }));
  }

  /** الوظيفة: قراءة إعداد معين مع قيمة افتراضية عند عدم وجوده */
  function getSetting(key, fallback = null) {
    return runTx(STORES.SETTINGS, "readonly", (store) => store.get(key)).then((record) =>
      record !== undefined && record !== null ? record.value : fallback
    );
  }

  return {
    openDB,
    saveBook,
    getBook,
    getAllBooks,
    deleteBook,
    clearLibrary,
    saveChat,
    getChat,
    saveSetting,
    getSetting,
  };
})();
