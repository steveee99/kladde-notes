import {
  buildAhoCorasick,
  findAhoCorasickMatches,
  type AhoCorasickAutomaton,
  type AutoLinkCandidate,
  type AutoLinkMatch,
} from '@kladde/shared';

interface PendingJob {
  noteId: string;
  resolve: (matches: AutoLinkMatch[]) => void;
}

let worker: Worker | null = null;
let indexedStamp = -1;
let nextJobId = 1;
const pendingJobs = new Map<number, PendingJob>();
const latestJobByNote = new Map<string, number>();

// Fallback when Web Workers are unavailable (e.g. jsdom unit tests)
let fallbackAutomaton: { stamp: number; value: AhoCorasickAutomaton } | null = null;

function ensureWorker(): Worker | null {
  if (typeof Worker === 'undefined') return null;
  if (worker) return worker;
  try {
    worker = new Worker(new URL('./autoLink.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<{ type: 'matches'; jobId: number; matches: AutoLinkMatch[] }>) => {
      if (e.data.type !== 'matches') return;
      const job = pendingJobs.get(e.data.jobId);
      if (!job) return;
      pendingJobs.delete(e.data.jobId);
      if (latestJobByNote.get(job.noteId) !== e.data.jobId) {
        job.resolve([]);
        return;
      }
      job.resolve(e.data.matches);
    };
    worker.onerror = () => {
      for (const job of pendingJobs.values()) job.resolve([]);
      pendingJobs.clear();
      worker = null;
      indexedStamp = -1;
    };
    return worker;
  } catch {
    return null;
  }
}

export function scanAutoLinksAsync(
  noteId: string,
  text: string,
  stamp: number,
  getCandidates: () => AutoLinkCandidate[]
): Promise<AutoLinkMatch[]> {
  const jobId = nextJobId++;
  latestJobByNote.set(noteId, jobId);

  const w = ensureWorker();
  if (w) {
    if (indexedStamp !== stamp) {
      indexedStamp = stamp;
      w.postMessage({ type: 'index', stamp, candidates: getCandidates() });
    }
    return new Promise<AutoLinkMatch[]>((resolve) => {
      pendingJobs.set(jobId, { noteId, resolve });
      w.postMessage({ type: 'scan', jobId, stamp, noteId, text });
    });
  }

  return new Promise<AutoLinkMatch[]>((resolve) => {
    setTimeout(() => {
      if (latestJobByNote.get(noteId) !== jobId) {
        resolve([]);
        return;
      }
      if (!fallbackAutomaton || fallbackAutomaton.stamp !== stamp) {
        fallbackAutomaton = { stamp, value: buildAhoCorasick(getCandidates()) };
      }
      resolve(findAhoCorasickMatches(fallbackAutomaton.value, text, noteId || undefined));
    }, 0);
  });
}
