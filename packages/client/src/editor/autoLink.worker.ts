import {
  buildAhoCorasick,
  findAhoCorasickMatches,
  type AhoCorasickAutomaton,
  type AutoLinkCandidate,
  type AutoLinkMatch,
} from '@kladde/shared';

type WorkerRequest =
  | { type: 'index'; stamp: number; candidates: AutoLinkCandidate[] }
  | { type: 'scan'; jobId: number; stamp: number; noteId: string; text: string };

type WorkerResponse = { type: 'matches'; jobId: number; stamp: number; matches: AutoLinkMatch[] };

let currentStamp = -1;
let automaton: AhoCorasickAutomaton | null = null;

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const msg = event.data;
  if (msg.type === 'index') {
    currentStamp = msg.stamp;
    automaton = buildAhoCorasick(msg.candidates);
    return;
  }
  if (msg.type === 'scan') {
    if (!automaton || msg.stamp !== currentStamp) {
      const reply: WorkerResponse = { type: 'matches', jobId: msg.jobId, stamp: msg.stamp, matches: [] };
      self.postMessage(reply);
      return;
    }
    const matches = findAhoCorasickMatches(automaton, msg.text, msg.noteId || undefined);
    const reply: WorkerResponse = { type: 'matches', jobId: msg.jobId, stamp: msg.stamp, matches };
    self.postMessage(reply);
  }
};
