// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { parseProject, newProjectContent } from '@kladde/shared';
import { jiraProjectWidget } from '../src/views/JiraProjectView';

describe('projects with Jira as their source', () => {
  const project = (jira: { jql?: string; repos?: string[]; gitGroups?: string[]; jenkins?: string[]; releaseBranches?: string[] }) => ({
    id: 'db1',
    config: parseProject(newProjectContent('PAY', 'de', false, { jql: '', repos: [], gitGroups: [], jenkins: [], releaseBranches: [], ...jira }))!,
  });

  it('shows the tickets with their merge requests when repositories are named', () => {
    const p = project({ repos: ['team/api'], gitGroups: ['team/web'], jenkins: ['{project}/{branch}'], releaseBranches: ['release/{version}*'] });
    const board = jiraProjectWidget(p, 'board')!;
    expect(board).toMatchObject({ view: 'board', groupBy: 'status', source: { kind: 'jira.git', params: { jql: 'project = PAY ORDER BY rank', projects: ['team/api'], groups: ['team/web'], jenkins: ['{project}/{branch}'], releaseBranches: ['release/{version}*'] } } });
    expect(jiraProjectWidget(p, 'git')!.view).toBe('relations');
    expect(jiraProjectWidget(p, 'releases')!.view).toBe('releases');
    // One widget per project and tab: their results are kept apart
    expect(new Set(['board', 'git', 'releases'].map((tab) => jiraProjectWidget(p, tab as 'board')!.id)).size).toBe(3);
  });

  it('reads plain Jira tickets without repositories, and nothing for an ordinary project', () => {
    const p = project({ jql: 'project = PAY AND fixVersion = 10.101' });
    expect(jiraProjectWidget(p, 'git')).toMatchObject({ view: 'list', source: { kind: 'jira.issues', params: { jql: 'project = PAY AND fixVersion = 10.101' } } });
    expect(jiraProjectWidget(p, 'releases')!.view).toBe('releases');
    expect(jiraProjectWidget({ id: 'x', config: parseProject(newProjectContent('KLD'))! }, 'board')).toBeNull();
  });
});
