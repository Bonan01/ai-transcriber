// Executes the current hook and its real TypeScript helpers with deterministic
// React hook scheduling. Network and browser storage are the only substitutes.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';
import { File } from 'node:buffer';
import { webcrypto } from 'node:crypto';
import ts from 'typescript';

const sourceRoot = fileURLToPath(new URL('../../src/', import.meta.url));
export const tick = () => new Promise(resolve => setImmediate(resolve));
export const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
export function memoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return { getItem: key => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, String(value)), removeItem: key => data.delete(key), data };
}

export function queueHarness({ api: overrides = {}, storage = memoryStorage() } = {}) {
  let slots = [], cursor = 0, effects = [], result, scheduled = false, disposed = false;
  let now = 0, nextTimer = 0;
  const timers = new Map(), requests = [];
  const api = {
    getHistory: async () => [], getQueueState: async () => ({ is_paused: false }),
    saveHistory: async records => { requests.push({ method: 'PUT', records: structuredClone(records) }); },
    clearHistory: async () => { requests.push({ method: 'DELETE' }); },
    restoreAudio: async id => ({ media_id: `restored-${id}`, tracks: [] }),
    removeMedia: async () => {}, cancelTask: async () => {}, forgetTask: async () => {},
    pauseQueue: async () => {}, resumeQueue: async () => {},
    prepareMedia: async () => ({ media_id: 'prepared', tracks: [] }),
    uploadFile: async () => ({ file_id: 'uploaded' }), ...overrides,
  };
  const react = {
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
      return [slots[index], update => {
        slots[index] = typeof update === 'function' ? update(slots[index]) : update;
        schedule();
      }];
    },
    useRef(initial) { const index = cursor++; return slots[index] ?? (slots[index] = { current: initial }); },
    useCallback(callback, dependencies) {
      const index = cursor++;
      if (!slots[index] || dependencies.some((value, n) => value !== slots[index].dependencies[n])) slots[index] = { callback, dependencies };
      return slots[index].callback;
    },
    useEffect(callback, dependencies) {
      const index = cursor++, previous = slots[index];
      if (!previous || !dependencies || dependencies.some((value, n) => value !== previous.dependencies[n])) {
        slots[index] = { dependencies };
        effects.push(() => { previous?.cleanup?.(); slots[index].cleanup = callback(); });
      }
    },
  };
  const context = vm.createContext({ File, Error, DOMException, crypto: webcrypto, localStorage: storage, AbortController,
    setTimeout(callback, delay = 0) { const id = ++nextTimer; timers.set(id, { callback, due: now + delay }); return id; },
    clearTimeout(id) { timers.delete(id); },
  });
  const modules = new Map();
  function load(file) {
    if (modules.has(file)) return modules.get(file).exports;
    const loadedModule = { exports: {} };
    modules.set(file, loadedModule);
    const compiled = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    const requireModule = name => {
      if (name === 'react') return react;
      if (name === '@/lib/api') return { api };
      const target = name.startsWith('@/') ? path.join(sourceRoot, name.slice(2)) : path.resolve(path.dirname(file), name);
      return load(`${target}.ts`);
    };
    vm.runInContext(`(function(require,module,exports) {${compiled}\n})`, context, { filename: file })(requireModule, loadedModule, loadedModule.exports);
    return loadedModule.exports;
  }
  const { useQueue: queueHook } = load(path.join(sourceRoot, 'hooks/useQueue.ts'));
  function schedule() {
    if (scheduled || disposed) return;
    scheduled = true;
    queueMicrotask(() => { scheduled = false; if (!disposed) render(); });
  }
  function render() {
    cursor = 0; effects = [];
    result = queueHook('test-client');
    const pending = effects; effects = [];
    pending.forEach(run => run());
  }
  render();
  return {
    get result() { return result; }, api, storage, requests,
    async flush() { await tick(); await tick(); },
    async advance(milliseconds = 500) {
      now += milliseconds;
      for (const [id, timer] of [...timers]) {
        if (timer.due <= now && timers.delete(id)) timer.callback();
      }
      await tick(); await tick();
    },
    dispose() { disposed = true; slots.forEach(slot => slot?.cleanup?.()); },
  };
}
