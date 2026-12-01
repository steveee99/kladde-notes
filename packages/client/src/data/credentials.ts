import { useSyncExternalStore } from 'react';
import type { UserCredentials } from '@kladde/shared';
import { api, ApiError } from '../lib/api';
import { refreshConfluence } from '../lib/confluence';
import { ConnectionProblem, refreshConnections } from './cockpit';

let current: UserCredentials | null = null;
let currentError = '';
let job: Promise<UserCredentials | null> | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export async function refreshCredentials(): Promise<UserCredentials | null> {
  if (job) return job;
  job = api<UserCredentials>('/credentials')
    .then((c) => {
      current = c;
      currentError = '';
      return c;
    })
    .catch((err) => {
      currentError = (err as Error).message;
      return current;
    })
    .finally(() => {
      job = null;
      emit();
    });
  return job;
}

export function setCredentialsState(next: UserCredentials): void {
  current = next;
  currentError = '';
  emit();
}

export function useCredentials(): { credentials: UserCredentials | null; error: string } {
  const value = useSyncExternalStore(subscribe, () => current);
  return { credentials: value, error: currentError };
}

function mapError(err: unknown): never {
  if (err instanceof ApiError) {
    const data = err.data as { problem?: string; detail?: string };
    if (data.problem) throw new ConnectionProblem(data.problem, data.detail);
  }
  throw err;
}

export async function saveGitlabCredential(instanceId: string, token: string): Promise<UserCredentials> {
  try {
    const next = await api<UserCredentials>('/credentials/gitlab', { method: 'PUT', json: { instanceId, token } });
    setCredentialsState(next);
    void refreshConnections();
    return next;
  } catch (err) {
    mapError(err);
  }
}

export async function removeGitlabCredential(): Promise<UserCredentials> {
  const next = await api<UserCredentials>('/credentials/gitlab', { method: 'DELETE' });
  setCredentialsState(next);
  void refreshConnections();
  return next;
}

export async function saveAtlassianCredential(body: Record<string, unknown>): Promise<UserCredentials> {
  try {
    const next = await api<UserCredentials>('/credentials/atlassian', { method: 'PUT', json: body });
    setCredentialsState(next);
    void refreshConnections();
    void refreshConfluence();
    return next;
  } catch (err) {
    mapError(err);
  }
}

export async function removeAtlassianCredential(): Promise<UserCredentials> {
  const next = await api<UserCredentials>('/credentials/atlassian', { method: 'DELETE' });
  setCredentialsState(next);
  void refreshConnections();
  void refreshConfluence();
  return next;
}

export async function saveJenkinsCredential(body: Record<string, unknown>, id?: string): Promise<UserCredentials> {
  try {
    const url = id ? `/credentials/jenkins/${encodeURIComponent(id)}` : '/credentials/jenkins';
    const next = await api<UserCredentials>(url, { method: 'PUT', json: body });
    setCredentialsState(next);
    void refreshConnections();
    return next;
  } catch (err) {
    mapError(err);
  }
}

export async function removeJenkinsCredential(id?: string): Promise<UserCredentials> {
  const url = id ? `/credentials/jenkins/${encodeURIComponent(id)}` : '/credentials/jenkins';
  const next = await api<UserCredentials>(url, { method: 'DELETE' });
  setCredentialsState(next);
  void refreshConnections();
  return next;
}
