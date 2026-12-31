/**
 * Study-Bot — storage.js
 * IndexedDB persistence layer for books, per-book chat memory, and settings.
 */

const StudyStorage = (() => {
  const DB_NAME = "StudyBotDB";
  const DB_VERSION = 1;
  const STORES = {
    BOOKS: "books",
    CHATS: "chats",
    SETTINGS: "settings",
  };

  let dbInstance = null;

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

  /* ---------------- Books CRUD ---------------- */

  function saveBook(bookRecord) {
    const record = {
      ...bookRecord,
      updatedAt: Date.now(),
      createdAt: bookRecord.createdAt || Date.now(),
    };
    return runTx(STORES.BOOKS, "readwrite", (store) => store.put(record)).then(() => record);
  }

  function getBook(bookId) {
    return runTx(STORES.BOOKS, "readonly", (store) => store.get(bookId));
  }

  function getAllBooks() {
    return runTx(STORES.BOOKS, "readonly", (store) => store.getAll()).then((books) =>
      (books || []).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    );
  }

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

  /* ---------------- Per-Book Chat History ---------------- */

  function saveChat(bookId, messages) {
    if (!bookId) return Promise.resolve();
    const record = {
      bookId,
      messages: Array.isArray(messages) ? messages : [],
      updatedAt: Date.now(),
    };
    return runTx(STORES.CHATS, "readwrite", (store) => store.put(record));
  }

  function getChat(bookId) {
    if (!bookId) return Promise.resolve([]);
    return runTx(STORES.CHATS, "readonly", (store) => store.get(bookId)).then(
      (record) => (record && Array.isArray(record.messages) ? record.messages : [])
    );
  }

  /* ---------------- Settings & Subscription ---------------- */

  function saveSetting(key, value) {
    return runTx(STORES.SETTINGS, "readwrite", (store) => store.put({ key, value }));
  }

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
