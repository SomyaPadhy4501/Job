// In-memory stand-ins for IndexedDB and a File System Access folder, for the
// tailored-resume tests (test/tailored-local.test.mjs,
// test/extension-tailored-local.test.mjs). No tests here.

export function fakeIndexedDB() {
  const dbs = new Map();
  return {
    dbs,
    open(name, version = 1) {
      const req = {};
      setImmediate(() => {
        let db = dbs.get(name);
        const upgrade = !db || db.version < version;
        if (!db) dbs.set(name, (db = { version, stores: new Map() }));
        db.version = version;
        req.result = connection(db);
        if (upgrade) req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    },
  };
}

function connection(db) {
  return {
    objectStoreNames: { contains: (n) => db.stores.has(n) },
    createObjectStore(n, opts = {}) {
      db.stores.set(n, { keyPath: opts.keyPath, data: new Map() });
    },
    close() {},
    transaction(_names, mode = 'readonly') {
      const tx = { error: null };
      let pending = 0;
      let done = false;
      const finish = () =>
        setImmediate(() => {
          if (pending === 0 && !done) {
            done = true;
            tx.oncomplete?.();
          }
        });
      const request = (fn) => {
        const r = {};
        pending++;
        setImmediate(() => {
          try {
            r.result = fn();
          } catch (err) {
            pending--;
            r.error = tx.error = err;
            r.onerror?.();
            tx.onerror?.();
            return;
          }
          pending--;
          r.onsuccess?.();
          finish();
        });
        return r;
      };
      const writable = () => {
        if (mode !== 'readwrite') throw new Error('read-only transaction');
      };
      tx.objectStore = (n) => {
        const s = db.stores.get(n);
        if (!s) throw new Error(`no store ${n}`);
        return {
          get: (k) => request(() => (s.data.has(k) ? structuredClone(s.data.get(k)) : undefined)),
          getAll: () => request(() => [...s.data.values()].map((v) => structuredClone(v))),
          count: () => request(() => s.data.size),
          put: (v, k) =>
            request(() => {
              writable();
              const key = k ?? (s.keyPath ? v[s.keyPath] : undefined);
              s.data.set(key, structuredClone(v));
              return key;
            }),
          delete: (k) =>
            request(() => {
              writable();
              s.data.delete(k);
            }),
        };
      };
      finish();
      return tx;
    },
  };
}

const notFound = () => Object.assign(new Error('not found'), { name: 'NotFoundError' });

/** A folder as showDirectoryPicker() gives it: `files` maps names to bytes. */
export function fakeFolder(name = 'Tailored resumes') {
  const files = new Map();
  const handle = (n) => ({
    kind: 'file',
    name: n,
    async getFile() {
      if (!files.has(n)) throw notFound();
      return new Blob([files.get(n)]);
    },
    async createWritable() {
      const chunks = [];
      return {
        async write(blob) {
          chunks.push(new Uint8Array(await blob.arrayBuffer()));
        },
        async close() {
          files.set(n, Buffer.concat(chunks));
        },
      };
    },
  });
  return {
    kind: 'directory',
    name,
    files,
    async *entries() {
      for (const n of [...files.keys()]) yield [n, handle(n)];
    },
    async getFileHandle(n, opts = {}) {
      if (!files.has(n)) {
        if (!opts.create) throw notFound();
        files.set(n, new Uint8Array());
      }
      return handle(n);
    },
    async removeEntry(n) {
      if (!files.delete(n)) throw notFound();
    },
  };
}
