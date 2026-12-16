// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { INBOX_FOLDER, isHiddenPath, splitPath } from '@kladde/shared';
import { startSyncServer } from './support/syncServer';

// The navigation counts and the daily note lookup are kept until a note appears, goes or moves (#180):
// they must still follow every such change

let s: Awaited<ReturnType<typeof startSyncServer>>;
beforeEach(async () => {
  s = await startSyncServer();
});
afterEach(() => s.stop());

type Listed = { path: string; access: string; group?: string };
const counted = (vault: { list(): Listed[] }) => {
  const listed = vault.list().filter((n) => !isHiddenPath(n.path));
  return {
    inbox: listed.filter((n) => n.access === 'owner' && splitPath(n.path).folder === INBOX_FOLDER).length,
    shared: listed.filter((n) => n.access !== 'owner' && !n.group).length,
    own: listed.filter((n) => n.access === 'owner').length,
  };
};

describe('vault navigation counts', () => {
  it('match a full count after creating, editing, moving and deleting notes', async () => {
    const { vault } = await s.device();
    expect(vault.navCounts()).toEqual(counted(vault));

    const note = await vault.create(INBOX_FOLDER, 'Idee', '- [ ] Erledigen');
    expect(vault.navCounts()).toEqual(counted(vault));
    const before = vault.navCounts();

    await vault.toggleTask(note.id, 0);
    expect(vault.navCounts()).toBe(before);

    await vault.moveNote(note.id, 'Projekte');
    expect(vault.navCounts()).toEqual(counted(vault));
    expect(vault.navCounts().inbox).toBe(before.inbox - 1);

    await vault.remove(note.id);
    expect(vault.navCounts()).toEqual(counted(vault));
    expect(vault.navCounts().own).toBe(before.own - 1);
  });

  it('finds the daily note after it is created and not after it moved away', async () => {
    const { vault } = await s.device();
    const date = '2026-03-04';
    expect(vault.findDailyNote(date)).toBeUndefined();

    const daily = await vault.openDailyNote(date);
    expect(vault.findDailyNote(date)?.id).toBe(daily.id);

    await vault.moveNote(daily.id, 'Archiv');
    expect(vault.findDailyNote(date)).toBeUndefined();
  });
});
