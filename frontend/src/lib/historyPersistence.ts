import type { HistoryRecord } from "./types";

export const HISTORY_RECOVERY_KEY = "ai_transcriber_history_recovery";
export const LEGACY_HISTORY_KEY = "ai_transcriber_results";
const FORGOTTEN_TASKS_KEY = "ai_transcriber_forgotten_tasks";
const MAX_FORGOTTEN_TASKS = 2048;

export interface HistoryPersistenceStatus {
  state: "loading" | "saving" | "saved" | "error";
  message?: string;
}

export interface RecoverySnapshot {
  version: 1;
  revision: string;
  savedAt: number;
  records: HistoryRecord[];
  complete?: boolean;
  baseFingerprints?: string[];
}

type StorageAccess = Pick<Storage, "getItem" | "setItem" | "removeItem">;
type Operation = RecoverySnapshot & { kind: "save" | "clear"; fingerprint: string; recoveryStored: boolean; supersededRecovery?: string | null };

function validRecords(value: unknown): value is HistoryRecord[] {
  return Array.isArray(value) && value.every(record => record && typeof record === "object"
    && typeof record.localId === "string" && typeof record.name === "string"
    && typeof record.resultText === "string" && Array.isArray(record.segments)
    && record.segments.every((segment: unknown) => segment && typeof segment === "object"
      && "text" in segment && typeof segment.text === "string"
      && "start" in segment && typeof segment.start === "number" && Number.isFinite(segment.start)
      && "end" in segment && typeof segment.end === "number" && Number.isFinite(segment.end)));
}

export function readHistoryRecovery(storage: StorageAccess): RecoverySnapshot | undefined {
  let raw: string | null;
  let legacy: string | null;
  try { raw = storage.getItem(HISTORY_RECOVERY_KEY); legacy = storage.getItem(LEGACY_HISTORY_KEY); }
  catch { return undefined; }
  if (raw !== null) {
    const value = JSON.parse(raw) as Partial<RecoverySnapshot>;
    if (value.version !== 1 || !validRecords(value.records)) throw new Error("The local history recovery copy is invalid.");
    return value as RecoverySnapshot;
  }
  if (legacy === null) return undefined;
  const records: unknown = JSON.parse(legacy);
  if (!validRecords(records)) throw new Error("The local history recovery copy is invalid.");
  return { version: 1, revision: "legacy", savedAt: 0, records: records as HistoryRecord[], complete: true };
}

function canonicalJSON(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(item => canonicalJSON(item)).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value).filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => `${JSON.stringify(key)}:${canonicalJSON(item)}`).join(",")}}`;
  return JSON.stringify(value);
}

function historyFingerprint(records: HistoryRecord[]): string {
  const json = canonicalJSON(records);
  let first = 2166136261, second = 5381;
  for (let index = 0; index < json.length; index++) {
    first = Math.imul(first ^ json.charCodeAt(index), 16777619);
    second = Math.imul(second, 33) ^ json.charCodeAt(index);
  }
  return `${json.length}:${first >>> 0}:${second >>> 0}`;
}

/** Partial recovery is a patch; a full recovery can replace an unchanged baseline. */
export function recoverHistory(server: HistoryRecord[], recovery?: RecoverySnapshot): { records: HistoryRecord[]; conflict: boolean } {
  if (!recovery) return { records: server, conflict: false };
  const unchanged = recovery.baseFingerprints?.includes(historyFingerprint(server));
  if (recovery.complete !== false && (unchanged || historyFingerprint(server) === historyFingerprint(recovery.records))) {
    return { records: recovery.records, conflict: false };
  }
  // Older recovery copies have no baseline. Without one, neither copy can be
  // assumed to contain the other's independently saved edits.
  const baselineChanged = recovery.complete !== false && !unchanged;
  let conflict = false;
  const records = [...server];
  for (const incoming of recovery.records) {
    const index = records.findIndex(current => current.localId === incoming.localId
      || (incoming.backendId && incoming.backendId === current.backendId));
    if (index < 0) { records.push(incoming); continue; }
    const current = records[index];
    if (current.status !== "idle" && incoming.status === "idle" && current.backendId === incoming.backendId) {
      // An interrupted worker snapshot is older than this task's saved result.
      continue;
    }
    const differentText = current.resultText !== incoming.resultText || canonicalJSON(current.segments) !== canonicalJSON(incoming.segments);
    if (baselineChanged && differentText && current.status !== "idle" && incoming.status !== "idle") {
      conflict = true;
      // Neither side may silently overwrite independently saved wording.
      records.push({ ...incoming, localId: `${incoming.localId}-recovered-${recovery.revision}`, backendId: undefined,
        name: `${incoming.name} (recovered edits)` });
    } else if (recovery.complete === false && current.status === "done" && incoming.status === "done"
      && (incoming.updatedAt ?? 0) <= (current.updatedAt ?? 0)) {
      // Raw worker snapshots do not replace already saved user wording.
      continue;
    } else if (recovery.complete === false && current.backendId && current.backendId === incoming.backendId) {
      // Live worker recovery knows the result, but not the saved recording's
      // identity or persistent listening source. Merge that result as a patch.
      records[index] = { ...incoming, localId: current.localId,
        cacheId: incoming.cacheId ?? current.cacheId, audioPath: incoming.audioPath ?? current.audioPath,
        audioSize: incoming.audioSize ?? current.audioSize, sourceSize: incoming.sourceSize ?? current.sourceSize,
        audioTracks: incoming.audioTracks ?? current.audioTracks, trackSpeakers: incoming.trackSpeakers ?? current.trackSpeakers,
        previousResult: incoming.status === "done" ? incoming.previousResult : incoming.previousResult ?? current.previousResult };
    } else records[index] = incoming;
  }
  return { records, conflict };
}

export function readForgottenTasks(storage: StorageAccess): Set<string> {
  try {
    const values: unknown = JSON.parse(storage.getItem(FORGOTTEN_TASKS_KEY) ?? "[]");
    return new Set(Array.isArray(values) ? values.filter((id): id is string => typeof id === "string").slice(-MAX_FORGOTTEN_TASKS) : []);
  } catch { return new Set(); }
}

export function storeForgottenTasks(storage: StorageAccess, tasks: Set<string>): void {
  // Worker snapshots are bounded to 200. Retain a much larger reconnect window.
  while (tasks.size > MAX_FORGOTTEN_TASKS) tasks.delete(tasks.values().next().value!);
  try { storage.setItem(FORGOTTEN_TASKS_KEY, JSON.stringify([...tasks])); } catch { /* The in-memory guard still protects this session. */ }
}

/** One writer owns PUT and DELETE ordering; each change has a recovery copy before I/O. */
export class HistoryWriter {
  private enabled = false;
  private disposed = false;
  private fingerprint: string | undefined;
  private baseFingerprint: string | undefined;
  private inFlightFingerprint: string | undefined;
  private pending: Operation[] = [];
  private running: Promise<void> | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly options: {
    storage: StorageAccess;
    save: (records: HistoryRecord[]) => Promise<void>;
    clear: () => Promise<void>;
    status: (status: HistoryPersistenceStatus) => void;
    debounceMs?: number;
  }) {}

  activate(): void { this.disposed = false; }

  baseline(records: HistoryRecord[]): void {
    this.enabled = true;
    this.baseFingerprint = historyFingerprint(records);
    // A partial snapshot staged before GET completed still needs a full save,
    // even when the eventual merged records happen to have identical content.
    this.fingerprint = this.pending.length ? undefined : JSON.stringify(records);
  }

  stage(records: HistoryRecord[], kind: "save" | "clear" = "save", complete = true): void {
    const fingerprint = JSON.stringify(records);
    if (kind === "save" && fingerprint === this.fingerprint) return;
    this.fingerprint = fingerprint;
    const snapshot: RecoverySnapshot = {
      version: 1, revision: crypto.randomUUID(), savedAt: Date.now(),
      complete,
      baseFingerprints: [...new Set([this.baseFingerprint, this.inFlightFingerprint].filter((value): value is string => !!value))],
      // Detach the recovery operation from later queue updates.
      records: JSON.parse(fingerprint) as HistoryRecord[],
    };
    let recoveryStored = false;
    let supersededRecovery: string | null | undefined;
    try {
      this.options.storage.setItem(HISTORY_RECOVERY_KEY, JSON.stringify(snapshot));
      recoveryStored = true;
    } catch {
      // Remember the exact stale copy, rather than trusting timestamps that may
      // be absent in older envelopes or affected by a clock adjustment.
      try { supersededRecovery = this.options.storage.getItem(HISTORY_RECOVERY_KEY); } catch { /* Storage is unavailable. */ }
    }
    const operation: Operation = { ...snapshot, kind, fingerprint, recoveryStored, supersededRecovery };
    if (kind === "clear") this.pending = [operation];
    else if (this.pending.at(-1)?.kind === "save") this.pending[this.pending.length - 1] = operation;
    else this.pending.push(operation);
    this.report(this.enabled ? { state: "saving", message: recoveryStored ? undefined : "Local recovery storage is unavailable. Saving history to disk…" }
      : { state: "error", message: recoveryStored ? "History has not been loaded. New changes have a local recovery copy; keep the app open and retry loading history."
        : "History has not been loaded and local recovery is unavailable. Keep the app open and retry loading history." });
    clearTimeout(this.timer);
    if (this.enabled && !this.disposed) this.timer = setTimeout(() => { void this.flush(); }, this.options.debounceMs ?? 500);
  }

  clear(): Promise<void> {
    this.enabled = true; // An explicit Clear remains available even after a failed initial read.
    this.stage([], "clear");
    return this.flush();
  }

  retry(): Promise<void> { return this.flush(); }

  private report(status: HistoryPersistenceStatus): void {
    if (!this.disposed) this.options.status(status);
  }

  private acknowledge(operation: Operation): void {
    try {
      const raw = this.options.storage.getItem(HISTORY_RECOVERY_KEY);
      const superseded = !operation.recoveryStored && operation.supersededRecovery !== undefined
        && raw === operation.supersededRecovery;
      const current = raw && !superseded ? JSON.parse(raw) as Partial<RecoverySnapshot> : undefined;
      if (!current || current.revision === operation.revision || superseded) {
        this.options.storage.removeItem(HISTORY_RECOVERY_KEY);
        this.options.storage.removeItem(LEGACY_HISTORY_KEY);
      }
    } catch { /* A successful server save remains valid if browser storage is disabled. */ }
  }

  private flush(): Promise<void> {
    clearTimeout(this.timer);
    if (!this.enabled || this.disposed) return Promise.resolve();
    if (this.running) return this.running;
    this.running = (async () => {
      while (this.pending.length && !this.disposed) {
        const operation = this.pending.shift()!;
        this.inFlightFingerprint = historyFingerprint(operation.records);
        this.report({ state: "saving" });
        try {
          if (operation.kind === "clear") await this.options.clear();
          else await this.options.save(operation.records);
          this.baseFingerprint = this.inFlightFingerprint;
          this.acknowledge(operation);
          if (!this.pending.length) this.report({ state: "saved" });
        } catch (error) {
          if (this.pending.length) continue; // A newer complete snapshot supersedes the failed write.
          this.pending.push(operation);
          const detail = error instanceof Error ? error.message : "The history service is unavailable.";
          this.report({ state: "error", message: operation.recoveryStored
            ? `History could not be saved. A recovery copy is kept on this computer. ${detail}`
            : `History and its recovery copy could not be saved. Keep the app open and retry. ${detail}` });
          break;
        }
      }
    })().finally(() => { this.running = undefined; this.inFlightFingerprint = undefined; });
    return this.running;
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.timer);
  }
}
