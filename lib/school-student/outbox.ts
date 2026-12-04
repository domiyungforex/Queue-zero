// The on-device attendance outbox.
//
// A completed check-in is written here BEFORE any network attempt, with a
// device-generated check-in ID that the server uses as its idempotency
// request ID. The entry is the student's proof from the moment they tap
// submit: it survives a dead network, a closed tab and a restarted browser,
// and it is only ever resolved into a visible final state (sent, or
// rejected with the server's reason). Nothing is deleted silently: sent
// and rejected entries stay as history until the student dismisses them.

export type OutboxStatus = "PENDING" | "SENT" | "REJECTED";

export type OutboxEntry = {
  /** Device-generated check-in ID. Sent to the server as the request ID. */
  id: string;
  token: string;
  sessionId: string;
  nonce: string;
  fullName: string;
  matricNumber: string;
  /** The selfie as a data URL, held on the device until it is uploaded. Cleared once the entry reaches a final state. */
  photoDataUrl: string | null;
  /** The private storage path returned by the photo upload, kept so a retry after a crash never uploads twice. */
  photoPath: string | null;
  latitude: number | null;
  longitude: number | null;
  accuracy: number | null;
  locationCapturedAt: string | null;
  /** The moment the student tapped submit. The server judges by this time. */
  checkInCapturedAt: string;
  courseCode: string;
  courseTitle: string;
  organizationName: string;
  status: OutboxStatus;
  resultStatus: string | null;
  resultMessage: string | null;
  resultLocationStatus: string | null;
  resultNeedsReview: boolean | null;
  /**
   * The photo step's own refusal, when the server answered the upload but
   * could not take the photo right now (for example storage unavailable).
   * The entry stays PENDING and keeps retrying; the message exists so the
   * student who is standing online can be told the real reason at once,
   * instead of only seeing that the check-in is waiting.
   */
  lastPhotoError: string | null;
  recordedAt: string | null;
  attempts: number;
  createdAt: string;
  updatedAt: string;
};

export interface OutboxStore {
  put(entry: OutboxEntry): Promise<void>;
  get(id: string): Promise<OutboxEntry | undefined>;
  all(): Promise<OutboxEntry[]>;
  remove(id: string): Promise<void>;
}

export type OutboxDraft = {
  token: string;
  sessionId: string;
  nonce: string;
  fullName: string;
  matricNumber: string;
  photoDataUrl: string | null;
  latitude: number | null;
  longitude: number | null;
  accuracy: number | null;
  locationCapturedAt: string | null;
  checkInCapturedAt: string;
  courseCode: string;
  courseTitle: string;
  organizationName: string;
};

/**
 * Writes the completed check-in to the outbox and resolves only once the
 * write has landed. Callers must await this before any network attempt and
 * before showing the student their confirmation, so a tap can never be
 * lost between the button and the store.
 */
export async function enqueueCheckIn(
  store: OutboxStore,
  draft: OutboxDraft,
  options: { generateId?: () => string; now?: () => string } = {},
): Promise<OutboxEntry> {
  const generateId = options.generateId ?? (() => crypto.randomUUID());
  const now = (options.now ?? (() => new Date().toISOString()))();
  const entry: OutboxEntry = {
    ...draft,
    id: generateId(),
    photoPath: null,
    status: "PENDING",
    resultStatus: null,
    resultMessage: null,
    resultLocationStatus: null,
    resultNeedsReview: null,
    lastPhotoError: null,
    recordedAt: null,
    attempts: 0,
    createdAt: now,
    updatedAt: now,
  };
  await store.put(entry);
  return entry;
}

/** In-memory store with the same semantics as the IndexedDB store. Used as the fallback where IndexedDB is unavailable, and by tests. */
export function createMemoryOutboxStore(): OutboxStore {
  const entries = new Map<string, OutboxEntry>();
  return {
    async put(entry) {
      entries.set(entry.id, { ...entry });
    },
    async get(id) {
      const found = entries.get(id);
      return found ? { ...found } : undefined;
    },
    async all() {
      return [...entries.values()].map((entry) => ({ ...entry }));
    },
    async remove(id) {
      entries.delete(id);
    },
  };
}

const DATABASE_NAME = "turnmark-attendance";
const STORE_NAME = "outbox";

function openOutboxDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) {
        request.result.createObjectStore(STORE_NAME, { keyPath: "id" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Attendance storage could not be opened."));
  });
}

function idbRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Attendance storage failed."));
  });
}

async function withStore<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => Promise<T>): Promise<T> {
  const db = await openOutboxDatabase();
  try {
    const transaction = db.transaction(STORE_NAME, mode);
    const done = new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error ?? new Error("Attendance storage failed."));
      transaction.onabort = () => reject(transaction.error ?? new Error("Attendance storage was interrupted."));
    });
    const result = await run(transaction.objectStore(STORE_NAME));
    await done;
    return result;
  } finally {
    db.close();
  }
}

/** The durable browser store. One database, one object store, keyed by the check-in ID. */
export function createIndexedDbOutboxStore(): OutboxStore {
  return {
    async put(entry) {
      await withStore("readwrite", async (store) => {
        await idbRequest(store.put({ ...entry }));
      });
    },
    async get(id) {
      return withStore("readonly", async (store) => {
        const found = await idbRequest(store.get(id) as IDBRequest<OutboxEntry | undefined>);
        return found ? { ...found } : undefined;
      });
    },
    async all() {
      return withStore("readonly", async (store) => {
        const entries = await idbRequest(store.getAll() as IDBRequest<OutboxEntry[]>);
        return entries.map((entry) => ({ ...entry }));
      });
    },
    async remove(id) {
      await withStore("readwrite", async (store) => {
        await idbRequest(store.delete(id));
      });
    },
  };
}

/**
 * The store for this browser. IndexedDB is the durable path; where it is
 * unavailable (some private browsing modes) the in-memory store keeps the
 * outbox working for the life of the page instead of failing the check-in.
 */
export function createBrowserOutboxStore(): OutboxStore {
  if (typeof indexedDB === "undefined") return createMemoryOutboxStore();
  return createIndexedDbOutboxStore();
}
