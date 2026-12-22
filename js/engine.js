// Ana iş parçacığından PDF motoruna (engine-worker.js) erişim.
// engine.call(...) açık belgede işlem yapar; engine.job(...) uzun işi ayrı bir işçide çalıştırır.

export class EngineError extends Error {
  constructor(message, kind = "user", trace = "") {
    super(message);
    this.kind = kind;
    this.trace = trace;
  }
}

export class Cancelled extends Error {
  constructor() {
    super("İptal edildi");
    this.cancelled = true;
  }
}

class WorkerClient {
  constructor(name) {
    this.name = name;
    this.worker = new Worker(new URL("./engine-worker.js", import.meta.url), { type: "module", name });
    this.seq = 0;
    this.pending = new Map();
    this.onPhase = null;
    this.onState = null;
    this.dead = null;
    this.worker.onmessage = (e) => this._message(e.data);
    this.worker.onerror = (e) => {
      e.preventDefault?.();
      this._fail(new EngineError("PDF motoru durdu. Uygulamayı kapatıp yeniden açmayı deneyin.", "crash"));
    };
  }

  _fail(err) {
    this.dead = err;
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
  }

  _message(m) {
    if (m.event === "phase") {
      this.onPhase?.(m.phase);
      return;
    }
    const p = this.pending.get(m.id);
    if (!p) return;
    if (m.progress) {
      p.onProgress?.(m.progress);
      return;
    }
    this.pending.delete(m.id);
    if (m.state && this.onState) this.onState(m.state);
    if (m.ok) p.resolve(m.result);
    else {
      if (m.trace) console.error(m.trace);
      p.reject(new EngineError(m.error || "Bilinmeyen hata", m.kind || "user", m.trace || ""));
    }
  }

  call(method, args = {}, { onProgress, transfer = [] } = {}) {
    if (this.dead) return Promise.reject(this.dead);
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, onProgress });
      this.worker.postMessage({ id, method, args }, transfer);
    });
  }

  terminate() {
    this.worker.terminate();
    this._fail(new Cancelled());
  }
}

class Engine {
  constructor() {
    this.main = null;
    this.booting = null;
    this.phase = "";
    this.listeners = { state: new Set(), phase: new Set() };
  }

  on(kind, fn) {
    this.listeners[kind].add(fn);
    return () => this.listeners[kind].delete(fn);
  }

  _emit(kind, v) {
    for (const fn of this.listeners[kind]) {
      try { fn(v); } catch (e) { console.error(e); }
    }
  }

  start() {
    if (!this.booting) {
      this.main = new WorkerClient("zeko-motor");
      this.main.onPhase = (p) => {
        this.phase = p;
        this._emit("phase", p);
      };
      this.main.onState = (s) => this._emit("state", s);
      this.booting = this.main.call("__boot__", { mode: "main" }).then(async (r) => {
        this.phase = "ready";
        this._emit("phase", "ready");
        return r;
      }).catch((e) => {
        this.booting = null;
        throw e;
      });
    }
    return this.booting;
  }

  get ready() {
    return this.phase === "ready";
  }

  async call(method, args = {}, opts = {}) {
    await this.start();
    return this.main.call(method, args, opts);
  }

  /** Uzun işi ayrı işçide çalıştırır. opts.signal (AbortSignal) ile iptal edilebilir. */
  async job(name, args, { onProgress, onPhase, extra = [], signal } = {}) {
    if (signal?.aborted) throw new Cancelled();
    const w = new WorkerClient("zeko-is");
    w.onPhase = onPhase || null;
    const abort = () => w.terminate();
    signal?.addEventListener("abort", abort, { once: true });
    try {
      await w.call("__boot__", { mode: "job", extra });
      onPhase?.("run");
      const transfer = [];
      return await w.call(`job:${name}`, args, { onProgress, transfer });
    } catch (e) {
      if (signal?.aborted) throw new Cancelled();
      throw e;
    } finally {
      signal?.removeEventListener("abort", abort);
      w.worker.terminate();
    }
  }
}

export const engine = new Engine();
