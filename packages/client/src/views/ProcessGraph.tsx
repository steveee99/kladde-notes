/**
 * A process model as a graph: stages in columns by their distance from the start, ways forward as curves to the
 * right, ways back and rounds of a loop as arcs below. Titles wrap onto two lines, labels of ways get a halo in the
 * panel's color so they stay readable where they cross a line, and the space between the columns grows with the
 * labels that have to fit there. Used on a model's page, a run's page and in the process designer.
 */
import { useMemo } from 'react';
import { conditionText, loopBody, passedStages, predictStages, stageOf, type ProcessModel, type ProcessRunNode, type ProcessStage } from '@kladde/shared';
import { tl, useLang, type I18nKey, type Lang } from '../lib/i18n';

const T = (lang: Lang, key: string, vars?: Record<string, string | number>) => tl(lang, `proc.${key}` as I18nKey, vars);

interface GraphNode {
  id: string;
  x: number;
  y: number;
}

interface Edge {
  a: string;
  b: string;
  label: string;
  back: boolean;
  round?: boolean;
}

export const GW = 176;
export const GH = 62;
const ROW_GAP = 44;
/** Roughly the width of a character of the 12.5px title and the 10.5px mono labels */
const TITLE_CHAR = 6.9;
const MONO_CHAR = 6.4;
const TITLE_CHARS = Math.floor((GW - 24) / TITLE_CHAR);
const SUB_CHARS = Math.floor((GW - 24) / MONO_CHAR);

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, Math.max(1, n - 1))}…` : s);

/** Words onto at most `lines` lines of `max` characters; the last line ends with "…" when text is left over */
export function wrapLines(text: string, max: number, lines = 2): string[] {
  const out: string[] = [];
  let cur = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    let w = word;
    while (w.length > max) {
      if (cur) {
        out.push(cur);
        cur = '';
      }
      out.push(w.slice(0, max));
      w = w.slice(max);
    }
    if (!cur) cur = w;
    else if (cur.length + 1 + w.length <= max) cur += ` ${w}`;
    else {
      out.push(cur);
      cur = w;
    }
  }
  if (cur) out.push(cur);
  if (out.length <= lines) return out;
  const kept = out.slice(0, lines);
  kept[lines - 1] = cut(`${kept[lines - 1]} ${out[lines]}`, max);
  if (!kept[lines - 1].endsWith('…')) kept[lines - 1] = `${cut(kept[lines - 1], max - 1)}…`;
  return kept;
}

function edgesOf(model: ProcessModel, lang: Lang): Edge[] {
  const edges: Edge[] = [];
  const bodies = new Map(model.stages.filter((st) => st.kind === 'loop').map((st) => [st.id, loopBody(model, st)]));
  for (const st of model.stages) {
    if (st.kind === 'loop' && st.body) edges.push({ a: st.id, b: st.body, label: T(lang, 'legend.loop'), back: false });
    const seen = new Set<string>();
    for (const o of st.options) {
      if (seen.has(o.to)) continue;
      seen.add(o.to);
      const same = st.options.filter((x) => x.to === o.to);
      edges.push({ a: st.id, b: o.to, label: same.length > 1 ? T(lang, 'values', { n: same.length }) : o.label, back: false, round: bodies.get(o.to)?.has(st.id) });
    }
    for (const t of st.next) edges.push({ a: st.id, b: t.to, label: t.label || (t.end ? t.end : ''), back: t.back, round: bodies.get(t.to)?.has(st.id) });
  }
  return edges;
}

/** Stages in columns by their distance from the start along the ways forward */
function layout(m: ProcessModel, gap: number): { nodes: Map<string, GraphNode>; width: number; height: number } {
  const level = new Map<string, number>([[m.start, 0]]);
  const queue = [m.start];
  // A loop's round comes right after the loop (next to its way out), so its stages sit next to it, not at the end
  const forward = (st: ProcessStage) => [...(st.kind === 'loop' && st.body ? [st.body] : []), ...st.options.map((o) => o.to), ...st.next.filter((t) => !t.back).map((t) => t.to)];
  while (queue.length) {
    const id = queue.shift()!;
    const st = stageOf(m, id);
    if (!st) continue;
    for (const to of forward(st)) {
      if (level.has(to)) continue;
      level.set(to, level.get(id)! + 1);
      queue.push(to);
    }
  }
  let extra = Math.max(0, ...level.values()) + 1;
  for (const st of m.stages) if (!level.has(st.id)) level.set(st.id, extra++);
  const columns = new Map<number, string[]>();
  for (const st of m.stages) {
    const l = level.get(st.id)!;
    columns.set(l, [...(columns.get(l) ?? []), st.id]);
  }
  const rows = Math.max(1, ...[...columns.values()].map((c) => c.length));
  const height = rows * (GH + ROW_GAP) + 60;
  const nodes = new Map<string, GraphNode>();
  const order = [...columns.keys()].sort((a, b) => a - b);
  order.forEach((l, col) => {
    const ids = columns.get(l)!;
    const top = (height - ids.length * (GH + ROW_GAP)) / 2 + ROW_GAP / 2 + 6;
    ids.forEach((id, i) => nodes.set(id, { id, x: 20 + col * (GW + gap), y: top + i * (GH + ROW_GAP) }));
  });
  return { nodes, width: 40 + order.length * (GW + gap) - gap, height };
}

export interface ProcessGraphProps {
  model: ProcessModel;
  node?: ProcessRunNode;
  vars?: Record<string, string>;
  selected: string;
  onSelect: (id: string) => void;
  /** The designer: the stage a new way starts from */
  from?: string;
}

export function ProcessGraph({ model, node, vars, selected, onSelect, from }: ProcessGraphProps) {
  const lang = useLang();
  const edges = useMemo(() => edgesOf(model, lang), [model, lang]);
  // The space between the columns fits the longest label of a way forward (within bounds)
  const gap = useMemo(() => {
    const longest = Math.max(0, ...edges.filter((e) => !e.back && !e.round).map((e) => e.label.length));
    return Math.round(Math.min(170, Math.max(64, longest * MONO_CHAR + 28)));
  }, [edges]);
  const labelChars = Math.floor((gap + 40) / MONO_CHAR);
  const { nodes, width, height } = useMemo(() => layout(model, gap), [model, gap]);
  const done = node ? passedStages(node) : new Set<string>();
  const skipped = new Set<string>();
  if (node) {
    for (const h of node.hist) if (h.skipped) skipped.add(h.stage);
    if (node.state === 'running') for (const p of predictStages(model, node, vars ?? node.vars)) if ('id' in p && p.skipped) skipped.add(p.id);
  }
  const taken = new Set<string>();
  if (node) {
    const path = node.hist.map((h) => h.stage);
    if (node.state === 'running') path.push(node.stage);
    for (let i = 0; i < path.length - 1; i++) taken.add(`${path[i]}>${path[i + 1]}`);
  }

  // Geometry first: arcs below are staggered so that their labels do not sit on top of each other
  let arcs = 0;
  let bottom = height;
  const drawn = edges.map((e) => {
    const a = nodes.get(e.a);
    const b = nodes.get(e.b);
    if (!a || !b) return null;
    let d: string;
    let lx: number;
    let ly: number;
    let below = false;
    if (a.x === b.x && a.id !== b.id) {
      // Within one column: straight down on the left, any other way as a bend on the right, never through a box
      if (!e.back && !e.round && b.y > a.y) {
        const x = a.x + GW / 2 - 16;
        d = `M${x} ${a.y + GH} L ${x} ${b.y - 6}`;
        lx = x;
        ly = (a.y + GH + b.y) / 2 + 4;
      } else {
        const x = a.x + GW;
        const y1 = a.y + GH / 2;
        const y2 = b.y + GH / 2;
        const bend = 34;
        d = `M${x} ${y1} C ${x + bend} ${y1}, ${x + bend} ${y2}, ${x + 6} ${y2}`;
        lx = x + bend - 4;
        ly = (y1 + y2) / 2 + 4;
      }
    } else if (e.back || e.round || b.x <= a.x) {
      below = true;
      const k = arcs++;
      const x1 = a.x + GW / 2 + 10;
      const x2 = b.x + GW / 2 - 10;
      const y = Math.max(a.y, b.y) + GH;
      const depth = 28 + Math.min(120, Math.abs(x1 - x2) / 8) + (k % 4) * 18;
      d = `M${x1} ${a.y + GH} C ${x1} ${y + depth}, ${x2} ${y + depth}, ${x2} ${b.y + GH + 6}`;
      lx = (x1 + x2) / 2;
      ly = y + depth * 0.75 + 4;
      bottom = Math.max(bottom, ly + 16);
    } else {
      const x1 = a.x + GW;
      const y1 = a.y + GH / 2;
      const x2 = b.x;
      const y2 = b.y + GH / 2;
      const mx = (x1 + x2) / 2;
      d = `M${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2 - 6} ${y2}`;
      lx = mx;
      ly = y1 === y2 ? y1 - 8 : (y1 + y2) / 2 - 6;
    }
    return { e, d, lx, ly, below };
  });
  const svgHeight = Math.ceil(bottom + 8);

  return (
    <div className="overflow-x-auto rounded-lg border border-line bg-panel">
      <svg width={width} height={svgHeight} viewBox={`0 0 ${width} ${svgHeight}`} role="group" aria-label={T(lang, 'graphLabel', { name: model.title })} className="block">
        <defs>
          {[
            ['pa', 'rgb(var(--edge))'],
            ['pb', 'rgb(var(--amber))'],
            ['pt', 'rgb(var(--acc))'],
            ['pr', 'rgb(var(--violet))'],
          ].map(([id, fill]) => (
            <marker key={id} id={id} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0 0L10 5L0 10z" fill={fill} />
            </marker>
          ))}
        </defs>
        {drawn.map((g, i) => {
          if (!g) return null;
          const { e, d } = g;
          const t = taken.has(`${e.a}>${e.b}`);
          const stroke = e.back ? 'stroke-amber' : e.round ? 'stroke-violet' : t ? 'stroke-acc' : 'stroke-edge';
          return <path key={i} d={d} fill="none" strokeWidth={t ? 1.8 : 1.4} className={stroke} strokeDasharray={e.back || e.round ? '4 4' : undefined} markerEnd={`url(#${e.back ? 'pb' : e.round ? 'pr' : t ? 'pt' : 'pa'})`} />;
        })}
        {model.stages.map((st) => {
          const p = nodes.get(st.id)!;
          const cur = node?.state === 'running' && node.stage === st.id;
          const isDone = done.has(st.id) && !cur;
          const sub = st.kind === 'choice' ? T(lang, 'graph.choice', { n: st.options.length }) : st.kind === 'end' ? T(lang, 'graph.end') : st.kind === 'sub' ? T(lang, 'graph.sub', { name: st.process }) : st.kind === 'loop' ? T(lang, 'graph.loop', { n: st.max }) : T(lang, st.steps.length === 1 ? 'graph.oneStep' : 'graph.steps', { n: st.steps.length });
          const script = !!(st.onEnter || st.onExit);
          const title = wrapLines(st.title, TITLE_CHARS, 2);
          const rx = st.kind === 'choice' ? 16 : st.kind === 'end' ? 26 : 6;
          const fill = isDone ? 'fill-acc-bg' : st.kind === 'end' ? 'fill-raised' : 'fill-bg';
          const stroke = selected === st.id ? 'stroke-amber' : from === st.id ? 'stroke-acc' : cur ? 'stroke-acc' : isDone ? 'stroke-acc-line' : 'stroke-line2';
          const firstY = title.length > 1 ? p.y + 19 : p.y + 25;
          return (
            <g
              key={st.id}
              role="button"
              tabIndex={0}
              aria-pressed={selected === st.id}
              aria-label={st.title}
              className={`cursor-pointer ${skipped.has(st.id) ? 'opacity-50' : ''}`}
              onClick={() => onSelect(st.id)}
              onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onSelect(st.id))}
              data-graph-stage={st.id}
            >
              <title>{st.title}</title>
              {st.kind === 'sub' && <rect x={p.x - 4} y={p.y - 4} width={GW + 8} height={GH + 8} rx={9} fill="none" className="stroke-violet/60" strokeWidth={1.2} />}
              {st.kind === 'loop' && <rect x={p.x - 4} y={p.y - 4} width={GW + 8} height={GH + 8} rx={10} fill="none" className="stroke-violet/60" strokeWidth={1.2} strokeDasharray="4 3" />}
              <rect x={p.x} y={p.y} width={GW} height={GH} rx={rx} className={`${fill} ${stroke}`} strokeWidth={selected === st.id || cur || from === st.id ? 2 : 1.2} strokeDasharray={st.when || from === st.id ? '5 4' : undefined} />
              {title.map((line, i) => (
                <text key={i} x={p.x + 12} y={firstY + i * 15} className="fill-text text-[12.5px] font-medium">
                  {line}
                </text>
              ))}
              <text x={p.x + 12} y={p.y + GH - 11} className={`font-mono text-[10.5px] ${st.kind === 'sub' || st.kind === 'loop' ? 'fill-violet' : 'fill-muted'}`}>
                {cut(sub, script ? SUB_CHARS - 4 : SUB_CHARS)}
              </text>
              {script && (
                <text x={p.x + GW - 10} y={p.y + GH - 11} textAnchor="end" className="fill-muted font-mono text-[10px]">
                  {'</>'}
                  <title>{T(lang, 'script')}</title>
                </text>
              )}
              {st.when && (
                <text x={p.x + 4} y={p.y - 8} className="fill-amber font-mono text-[10.5px]" stroke="rgb(var(--panel))" strokeWidth={4} strokeLinejoin="round" paintOrder="stroke">
                  {cut(`when ${conditionText(st.when, lang)}`, SUB_CHARS + 4)}
                  <title>{`when ${conditionText(st.when, lang)}`}</title>
                </text>
              )}
            </g>
          );
        })}
        {/* Labels last, above the boxes and lines, each with a halo in the panel's color */}
        {drawn.map((g, i) =>
          g && g.e.label ? (
            <text
              key={`l${i}`}
              x={g.lx}
              y={g.ly}
              textAnchor="middle"
              className={`pointer-events-none font-mono text-[10.5px] ${g.e.back ? 'fill-amber' : g.e.round ? 'fill-violet' : 'fill-soft'}`}
              stroke="rgb(var(--panel))"
              strokeWidth={5}
              strokeLinejoin="round"
              paintOrder="stroke"
              data-graph-label
            >
              {cut(g.e.label, g.below ? 40 : labelChars)}
              <title>{g.e.label}</title>
            </text>
          ) : null
        )}
      </svg>
    </div>
  );
}

export function GraphLegend() {
  const lang = useLang();
  return (
    <div className="mt-2.5 flex flex-wrap items-center gap-4 text-body-s text-muted">
      <span className="flex items-center gap-1.5">
        <i className="inline-block w-5 border-t-[1.5px] border-edge" />
        {T(lang, 'legend.way')}
      </span>
      <span className="flex items-center gap-1.5">
        <i className="inline-block w-5 border-t-2 border-acc" />
        {T(lang, 'legend.taken')}
      </span>
      <span className="flex items-center gap-1.5">
        <i className="inline-block w-5 border-t-[1.5px] border-dashed border-amber" />
        {T(lang, 'legend.back')}
      </span>
      <span className="flex items-center gap-1.5">
        <i className="inline-block h-3 w-4 rounded-[3px] border border-dashed border-line2" />
        {T(lang, 'legend.when')}
      </span>
      <span className="flex items-center gap-1.5">
        <i className="inline-block h-3 w-4 rounded-[3px] border border-line2 outline outline-1 outline-offset-2 outline-violet/60" />
        {T(lang, 'legend.sub')}
      </span>
      <span className="flex items-center gap-1.5">
        <i className="inline-block w-5 border-t-[1.5px] border-dashed border-violet" />
        {T(lang, 'legend.loop')}
      </span>
    </div>
  );
}
