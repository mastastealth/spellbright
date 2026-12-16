/**
 * IndexedDB persistence for the static build.
 *
 * Stores:
 *   progress  keyPath "wordId"
 *   attempts  keyPath "id" (autoIncrement), indexes on localDate and wordId
 *   meta      keyPath "key" (placement test result under key "placement")
 */

export const DB_NAME = "spellbright";
export const DB_VERSION = 2;
const PROGRESS = "progress";
const ATTEMPTS = "attempts";
const META = "meta";
const PLACEMENT_KEY = "placement";

function requestPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("IndexedDB request failed"));
  });
}

function transactionDone(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error("IndexedDB transaction failed"));
    transaction.onabort = () => reject(transaction.error || new Error("IndexedDB transaction aborted"));
  });
}

function allowedOrigin() {
  return typeof location !== "undefined" ? location.origin : "this browser";
}

export class IdbStore {
  constructor(indexedDBImpl = globalThis.indexedDB) {
    this._factory = indexedDBImpl;
    this._db = null;
  }

  async open() {
    if (this._db) return this;
    if (!this._factory) {
      throw new Error(`IndexedDB is not available for ${allowedOrigin()}.`);
    }
    const request = this._factory.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(PROGRESS)) {
        db.createObjectStore(PROGRESS, { keyPath: "wordId" });
      }
      if (!db.objectStoreNames.contains(ATTEMPTS)) {
        const attempts = db.createObjectStore(ATTEMPTS, { keyPath: "id", autoIncrement: true });
        attempts.createIndex("localDate", "localDate", { unique: false });
        attempts.createIndex("wordId", "wordId", { unique: false });
      }
      if (!db.objectStoreNames.contains(META)) {
        db.createObjectStore(META, { keyPath: "key" });
      }
    };
    this._db = await requestPromise(request);
    this._db.onversionchange = () => {
      // Another tab wants to upgrade the schema; close so it does not block.
      this._db?.close();
      this._db = null;
    };
    return this;
  }

  _database() {
    if (!this._db) throw new Error("Progress storage is not open. Reload the page and try again.");
    return this._db;
  }

  async getAllProgress() {
    const db = this._database();
    const tx = db.transaction(PROGRESS, "readonly");
    const done = transactionDone(tx);
    const rows = await requestPromise(tx.objectStore(PROGRESS).getAll());
    await done;
    return new Map(rows.map((row) => [row.wordId, row]));
  }

  async getProgress(wordId) {
    const db = this._database();
    const tx = db.transaction(PROGRESS, "readonly");
    const done = transactionDone(tx);
    const row = await requestPromise(tx.objectStore(PROGRESS).get(wordId));
    await done;
    return row || null;
  }

  /**
   * Save the updated card and append one attempt in a single transaction.
   * `attempt` must not include an id; IndexedDB assigns it.
   */
  async saveAnswer(card, attempt) {
    const db = this._database();
    const tx = db.transaction([PROGRESS, ATTEMPTS], "readwrite");
    const done = transactionDone(tx);
    tx.objectStore(PROGRESS).put(card);
    tx.objectStore(ATTEMPTS).add(attempt);
    await done;
  }

  async getAllAttempts() {
    const db = this._database();
    const tx = db.transaction(ATTEMPTS, "readonly");
    const done = transactionDone(tx);
    const rows = await requestPromise(tx.objectStore(ATTEMPTS).getAll());
    await done;
    return rows;
  }

  /** Return the saved placement record ({key, placedIds, result}) or null. */
  async getPlacement() {
    const db = this._database();
    const tx = db.transaction(META, "readonly");
    const done = transactionDone(tx);
    const row = await requestPromise(tx.objectStore(META).get(PLACEMENT_KEY));
    await done;
    return row || null;
  }

  async savePlacement(record) {
    const db = this._database();
    const tx = db.transaction(META, "readwrite");
    const done = transactionDone(tx);
    tx.objectStore(META).put({ ...record, key: PLACEMENT_KEY });
    await done;
  }

  async reset() {
    const db = this._database();
    const tx = db.transaction([PROGRESS, ATTEMPTS, META], "readwrite");
    const done = transactionDone(tx);
    tx.objectStore(PROGRESS).clear();
    tx.objectStore(ATTEMPTS).clear();
    tx.objectStore(META).clear();
    await done;
  }

  /** Read all stores in one consistent transaction for a backup file. */
  async exportData() {
    const db = this._database();
    const tx = db.transaction([PROGRESS, ATTEMPTS, META], "readonly");
    const done = transactionDone(tx);
    const progressPromise = requestPromise(tx.objectStore(PROGRESS).getAll());
    const attemptsPromise = requestPromise(tx.objectStore(ATTEMPTS).getAll());
    const placementPromise = requestPromise(tx.objectStore(META).get(PLACEMENT_KEY));
    const [progress, attempts, placement] = await Promise.all([progressPromise, attemptsPromise, placementPromise]);
    await done;
    return { progress, attempts, placement: placement || null };
  }

  /** Replace everything with validated arrays/placement from a backup file. */
  async replaceAll(progressRows, attemptRows, placement = null) {
    const db = this._database();
    const tx = db.transaction([PROGRESS, ATTEMPTS, META], "readwrite");
    const done = transactionDone(tx);
    const progressStore = tx.objectStore(PROGRESS);
    const attemptsStore = tx.objectStore(ATTEMPTS);
    const metaStore = tx.objectStore(META);
    progressStore.clear();
    attemptsStore.clear();
    metaStore.clear();
    for (const row of progressRows) progressStore.put(row);
    // Imported attempts have no ids in the sanitized backup, so let the
    // autoIncrement key path assign fresh ones without collisions.
    for (const row of attemptRows) attemptsStore.add(row);
    if (placement) metaStore.put({ ...placement, key: PLACEMENT_KEY });
    await done;
  }
}
