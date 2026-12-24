import { liveQuery } from "dexie";
import { db } from "../db";
import { create } from "zustand";
import { toast } from "../store/ui";
import type { Note } from "../types";
import { agentBackend } from "./agentBackend";
import { buildAgentSnapshot } from "./agentSnapshot";
import { isTauri } from "./util";

const MIGRATION_KEY = "lafei:shared-notes-migrated:v1";
export const useSharedAccessEnabled = create(() => false);

let initialized = false;
let appVersion: string | undefined;
let queue: Promise<unknown> = Promise.resolve();
let timer: ReturnType<typeof setTimeout> | undefined;
let retryDelay = 500;
let published: string | undefined;

function serialize<T>(task: () => Promise<T>) {
  const next = queue.then(task);
  queue = next.catch(() => undefined);
  return next;
}

async function sharedNotes() {
  // 默认允许读取，只有用户明确关闭时才从共享快照移除。
  return db.notes.filter((note) => note.agentReadable !== false).toArray();
}

export function withoutAgentAccess({ agentReadable: _local, ...note }: Note): Note {
  return note;
}

async function publish(notes: Note[], version: string, force = false) {
  const signature = JSON.stringify(notes);
  if (!force && published === signature) return;
  try {
    await agentBackend.writeShared(buildAgentSnapshot(notes, [], version, { sharedNotes: true }));
    published = signature;
  } catch (error) {
    published = undefined;
    throw error;
  }
}

async function syncSharedNotes() {
  if (!appVersion) {
    const legacy = await agentBackend.sharedLegacy(localStorage.getItem(MIGRATION_KEY) !== "1");
    if (legacy.notes.length) {
      // Rebuild with the snapshot formatter so body, id and exposed metadata must all match.
      const candidates = new Map(legacy.notes.map(({ id, markdown }) => [id, markdown]));
      await db.transaction("rw", db.notes, async () => {
        const notes = (await db.notes.bulkGet([...candidates.keys()])).filter((note) => note !== undefined);
        const files = buildAgentSnapshot(notes, [], legacy.appVersion, { sharedNotes: true });
        const index = JSON.parse(files.find(({ path }) => path === "notes.index.json")!.contents) as
          Array<{ id: string; file: string }>;
        const byPath = new Map(files.map(({ path, contents }) => [path, contents]));
        for (const { id, file } of index) {
          if (byPath.get(file) === candidates.get(id)) await db.notes.update(id, { agentReadable: true });
        }
      });
    }
    if (legacy.notes.length) localStorage.setItem(MIGRATION_KEY, "1");
    await publish(await sharedNotes(), legacy.appVersion, true);
    appVersion = legacy.appVersion;
    useSharedAccessEnabled.setState(legacy.accessControlsEnabled);
  } else {
    await publish(await sharedNotes(), appVersion);
  }
}

function schedule(delay = 100) {
  if (timer !== undefined) return;
  timer = setTimeout(() => {
    timer = undefined;
    void serialize(syncSharedNotes).then(() => {
      retryDelay = 500;
    }).catch(() => {
      if (retryDelay === 500) toast("智能体共享同步失败，正在重试", "error");
      schedule(retryDelay);
      retryDelay = Math.min(retryDelay * 2, 30_000);
    });
  }, delay);
}

export function initializeSharedAgentExport() {
  if (!isTauri || initialized) return;
  initialized = true;
  // Dexie observes committed changes, including file sync, bulk imports and clears.
  liveQuery(sharedNotes).subscribe({ next: () => schedule(), error: () => schedule() });
  window.addEventListener("focus", () => schedule());
  schedule(0);
}

/** Withdraw affected notes from disk before committing a destructive local change. */
export function withSharedNotesRemoval<T>(ids: string[] | null, change: () => Promise<T>): Promise<T> {
  if (!isTauri || ids?.length === 0) return change();
  return serialize(async () => {
    try {
      const current = await sharedNotes();
      if (!current.length && !appVersion) return await change();
      if (!appVersion) await syncSharedNotes();
      const removed = ids === null ? null : new Set(ids);
      const remaining = removed ? current.filter(({ id }) => !removed.has(id)) : [];
      if (remaining.length !== current.length) await publish(remaining, appVersion!, true);
      return await change();
    } finally {
      schedule();
    }
  });
}

export function setNoteAgentAccess(id: string, allowed: boolean): Promise<boolean> {
  const change = async () => {
    const updated = await db.notes.update(id, { agentReadable: allowed });
    if (!updated) throw new Error("笔记不存在");
  };
  if (!useSharedAccessEnabled.getState()) return Promise.reject(new Error("只读入口尚未接入"));
  if (!allowed) return withSharedNotesRemoval([id], change).then(() => true);
  return serialize(async () => {
    if (!appVersion) await syncSharedNotes();
    await change();
    try {
      await syncSharedNotes();
      return true;
    } catch {
      schedule();
      return false;
    }
  });
}
