// @vitest-environment jsdom
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { markdown } from '@codemirror/lang-markdown';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { editorHost } from '../src/editor/host';
import { livePreview, noteIdFacet } from '../src/editor/livePreview';

describe('async auto-link decorations in livePreview', () => {
  const originalCandidates = editorHost.autoLinkCandidates;
  const originalHints = editorHost.autoLinkHints;
  const originalStamp = editorHost.autoLinkIndexStamp;

  afterEach(() => {
    editorHost.autoLinkCandidates = originalCandidates;
    editorHost.autoLinkHints = originalHints;
    editorHost.autoLinkIndexStamp = originalStamp;
    document.body.innerHTML = '';
  });

  it('renders note text immediately and applies auto-link decorations asynchronously', async () => {
    editorHost.autoLinkIndexStamp = () => 1;
    editorHost.autoLinkHints = () => undefined;
    editorHost.autoLinkCandidates = () => [
      { noteId: 'target-1', name: 'Apollo Launch', target: 'Apollo Launch' },
    ];

    const parent = document.createElement('div');
    document.body.appendChild(parent);
    const state = EditorState.create({
      doc: 'Preparing Apollo Launch tomorrow.',
      extensions: [markdown(), noteIdFacet.of('current-1'), livePreview()],
    });
    const view = new EditorView({ state, parent });

    // Text is rendered immediately, before async auto-link scan completes
    expect(parent.textContent).toContain('Preparing Apollo Launch tomorrow.');
    expect(parent.querySelector('.cm-autolink-widget')).toBeNull();

    // Wait for async scan + dispatch
    await vi.waitFor(() => {
      expect(parent.querySelector('.cm-autolink-widget')).not.toBeNull();
    });
    expect(parent.querySelector('.cm-autolink-text')?.textContent).toBe('Apollo Launch');
    view.destroy();
  });

  it('applies server-provided autoLinkHints immediately on initial render', () => {
    editorHost.autoLinkHints = () => ({
      resolved: {},
      autoLinks: [{ from: 10, to: 23, target: 'Apollo Launch' }],
    });

    const parent = document.createElement('div');
    document.body.appendChild(parent);
    const state = EditorState.create({
      doc: 'Preparing Apollo Launch tomorrow.',
      extensions: [markdown(), noteIdFacet.of('current-1'), livePreview()],
    });
    const view = new EditorView({ state, parent });

    expect(parent.querySelector('.cm-autolink-widget')).not.toBeNull();
    expect(parent.querySelector('.cm-autolink-text')?.textContent).toBe('Apollo Launch');
    view.destroy();
  });
});
