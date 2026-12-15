import { useEffect, useState, useSyncExternalStore } from 'react';
import type { GraphEdge, GraphNode, OnlineBuildingResponse } from '@kladde/shared';
import { api } from '../lib/api';
import { vault } from './vault';

/** Backlinks and unlinked mentions of a note from the server (online mode: the device holds only some texts) */
export interface OnlineLinks {
  backlinks: string[];
  mentions: string[];
  outgoingCount?: number;
  localGraph?: { nodes: GraphNode[]; edges: GraphEdge[] };
  building?: boolean;
  progress?: number;
}

export function isBuilding(res: unknown): res is OnlineBuildingResponse {
  return !!res && typeof res === 'object' && (res as { building?: unknown }).building === true;
}

/**
 * Polls an online endpoint while it returns `{ building: true, progress }` (HTTP 202),
 * calling `onProgress` on each update until the final payload arrives or `signal` aborts.
 */
export async function pollOnline<T>(
  fn: () => Promise<T | OnlineBuildingResponse>,
  onProgress?: (progress: number) => void,
  signal?: AbortSignal,
  delayMs = 250
): Promise<T> {
  for (;;) {
    const res = await fn();
    if (!isBuilding(res)) return res;
    onProgress?.(res.progress);
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, delayMs);
      signal?.addEventListener(
        'abort',
        () => {
          clearTimeout(timer);
          reject(new DOMException('Aborted', 'AbortError'));
        },
        { once: true }
      );
    });
  }
}

/**
 * The server's backlinks and mentions of `id`, asked again after every sync (others may have linked it meanwhile);
 * null outside online mode and until the first answer
 */
export function useOnlineBacklinks(id: string, enabled: boolean, depth = 0): OnlineLinks | null {
  const [links, setLinks] = useState<{ id: string; depth: number; value: OnlineLinks } | null>(null);
  const stamp = vault.lastSync;
  const indexStamp = useSyncExternalStore(vault.subscribeIndexStamp, vault.getIndexStamp);
  useEffect(() => {
    if (!enabled || !vault.online) return;
    const ctrl = new AbortController();
    let live = true;
    const q = depth > 0 ? `?depth=${depth}` : '';
    pollOnline(
      () => api<OnlineLinks | OnlineBuildingResponse>(`/online/backlinks/${encodeURIComponent(id)}${q}`),
      (progress) => {
        if (live) {
          setLinks((prev) =>
            prev?.id === id && !prev.value.building
              ? { id, depth, value: { ...prev.value, building: true, progress } }
              : { id, depth, value: { backlinks: [], mentions: [], building: true, progress } }
          );
        }
      },
      ctrl.signal
    )
      .then((value) => live && setLinks({ id, depth, value: { ...value, building: false } }))
      .catch(() => {});
    return () => {
      live = false;
      ctrl.abort();
    };
  }, [id, enabled, stamp, indexStamp, depth]);
  return links?.id === id && links.depth === depth ? links.value : null;
}
