import { describe, expect, it } from 'vitest';
import {
  COCKPIT_MAX_NAV_BUTTONS, cockpitBlockMarkdown, dashboardVariables, normalizeDashboard,
  normalizeDashboardItem, parseCockpitBlock, readShared, resolveNavButton, shareDashboard, shareWidget,
  type CockpitNavButton,
} from '../src/cockpit';
import { buildFromTemplate } from '../src/cockpitTemplates';

const button: CockpitNavButton = {
  label: '{{var:team|Core}} · {{me}}',
  destination: 'https://gitlab.example.com/group/project/-/merge_requests?target_branch={{var:branch}}&author={{me}}#{{this.section}}',
  tooltip: 'Open {{var:repo}}',
  color: '#8877aa',
  style: 'filled',
  icon: 'mr',
};
const widget = { kind: 'nav', layout: 'grid', size: 'large', width: 3, buttons: [button] };

describe('cockpit navigation', () => {
  it('normalizes, bounds and round-trips navigation without sharing variable values by default', () => {
    const item = normalizeDashboardItem({
      ...widget, source: { kind: 'gitlab.mrs' },
      buttons: [
        { ...button, label: 'x'.repeat(200), color: '#8877AA', ignored: true },
        { ...button, destination: 'javascript:alert(1)' },
        { ...button, color: 'rgb(0,0,0)', style: 'other', icon: 'unknown', tooltip: 'x'.repeat(300) },
        ...Array.from({ length: 30 }, () => button),
      ],
    });
    expect(item).not.toHaveProperty('source');
    expect(item).toMatchObject({ kind: 'nav', layout: 'grid', size: 'large', width: 3 });
    expect(item && 'buttons' in item && item.buttons).toHaveLength(COCKPIT_MAX_NAV_BUTTONS - 1);
    expect(item && 'buttons' in item && item.buttons?.slice(0, 2)).toEqual([
      { ...button, label: 'x'.repeat(120) },
      { ...button, icon: undefined, color: 'accent', style: 'tonal', tooltip: 'x'.repeat(240) },
    ]);

    const d = normalizeDashboard({ widgets: [widget], vars: { branch: 'release' } });
    const [nav] = d.widgets;
    expect(dashboardVariables(d.widgets)).toEqual(['team', 'branch', 'repo']);
    expect(readShared(shareWidget(nav))).toMatchObject({ kind: 'widgets', widgets: [widget] });
    expect(readShared(shareDashboard(d))).toMatchObject({ kind: 'dashboard', dashboard: { vars: { team: '', branch: '', repo: '' }, widgets: [widget] } });
    expect(readShared(shareDashboard(d, { withValues: true }))).toMatchObject({ dashboard: { vars: { branch: 'release' } } });
    const md = cockpitBlockMarkdown(nav);
    expect(parseCockpitBlock(md.slice('```cockpit\n'.length, -'\n```'.length))).toMatchObject(widget);
    expect(readShared(md)).toMatchObject({ kind: 'widgets', widgets: [widget] });
    expect(parseCockpitBlock('kind: nav\nbuttons:\n  - label: Tasks\n    destination: /tasks')).toMatchObject({ kind: 'nav', buttons: [{ label: 'Tasks', destination: '/tasks' }] });
  });

  it('fills URL components, labels and tooltips, with literal text and empty states', () => {
    const vars = { branch: 'release/1 & #2', repo: '<summary>', 'this.section': 'CI/CD' };
    expect(resolveNavButton(button, vars, 'a+b')).toEqual({
      label: 'Core · a+b', tooltip: 'Open <summary>', hidden: false,
      target: { kind: 'external', value: 'https://gitlab.example.com/group/project/-/merge_requests?target_branch=release%2F1%20%26%20%232&author=a%2Bb#CI%2FCD' },
    });
    expect(resolveNavButton(button, {}, 'anna')).toMatchObject({ hidden: false, target: null });
    expect(resolveNavButton({ ...button, hideWhenEmpty: true }, { ...vars, repo: '' }, 'anna').hidden).toBe(true);
    expect(resolveNavButton(button, { ...vars, branch: '\uD800' }, 'anna').target).toBeNull();
    expect(resolveNavButton({ ...button, destination: '/tasks?owner={{me}}' }, vars, 'a+b').target).toEqual({ kind: 'route', value: '/tasks?owner=a%2Bb' });
    expect(resolveNavButton({ ...button, destination: '[[{{this.section}}]]' }, vars).target).toEqual({ kind: 'wiki', value: 'CI/CD' });
    expect(resolveNavButton({ ...button, destination: '0eb691ee-687d-46fe-b662-51474b358dac' }, vars).target?.kind).toBe('note');
  });

  it.each([
    'javascript:alert(1)', 'data:text/html,test', 'mailto:test@example.com', '//example.com',
    '/\\example.com', '/a/..//example.com', '/n/%E0%A4', 'https://{{var:host}}/test',
    'https://user:pass@example.com/', '{{var:url}}', '/tasks?broken={{unknown}}',
  ])('discards an invalid destination %s', (destination) => {
    expect(normalizeDashboardItem({ ...widget, buttons: [{ ...button, destination }] })).toMatchObject({ buttons: [] });
  });

  it('uses the Jira project parameter in template navigation', () => {
    const dashboard = buildFromTemplate('jira', { project: 'pay', jiraUrl: 'https://jira.example.com/teams/' }, 'en');
    const nav = dashboard?.widgets.find((item) => 'kind' in item && item.kind === 'nav');
    expect(nav).toMatchObject({ buttons: [{ destination: 'https://jira.example.com/teams/browse/{{var:project}}' }, { label: 'Open issues' }] });
    const first = nav && 'buttons' in nav ? nav.buttons?.[0] : undefined;
    expect(first && resolveNavButton(first, dashboard?.vars ?? {}).target?.value).toBe('https://jira.example.com/teams/browse/PAY');
  });
});
