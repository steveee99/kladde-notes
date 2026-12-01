import { describe, expect, it } from 'vitest';
import { addStage, blankStage, freeStageId, changeStageKind, connectStages, disconnectStages, freeStepId, moveStage, normalizeProcess, processProblems, removeStage, renameStage, type ProcessModel } from '../src/index';

const model = (): ProcessModel =>
  normalizeProcess({
    title: 'Test',
    stages: [
      { id: 'a', title: 'A', steps: [{ id: 's1', label: 'one' }], next: [{ to: 'b' }] },
      { id: 'b', title: 'B', next: [{ to: 'end' }] },
      { id: 'end', kind: 'end', title: 'End' },
    ],
  })!;

describe('process designer edits', () => {
  it('inserts a stage behind another and keeps the chain', () => {
    const { model: m, id } = addStage(model(), 'steps', 'New', 'a');
    expect(m.stages.map((s) => s.id)).toEqual(['a', id, 'b', 'end']);
    expect(m.stages[0].next[0].to).toBe(id);
    expect(m.stages[1].next[0].to).toBe('b');
    expect(processProblems(m)).toEqual([]);
  });

  it('turns the onward way into the first option of an inserted decision', () => {
    const { model: m, id } = addStage(model(), 'choice', 'Pick', 'a');
    const st = m.stages.find((s) => s.id === id)!;
    expect(st.next).toEqual([]);
    expect(st.options).toEqual([{ value: 'b', label: 'B', hint: '', to: 'b' }]);
  });

  it('adds an unconnected stage behind a choice or without a stage', () => {
    const { model: m, id } = addStage(model(), 'end', 'Other end');
    expect(m.stages.at(-1)!.id).toBe(id);
    expect(m.stages.every((s) => s.next.every((t) => t.to !== id))).toBe(true);
  });

  it('connects stages as a way, a way back, an option or a round', () => {
    let m = connectStages(model(), 'b', 'a');
    expect(m.stages[1].next.find((t) => t.to === 'a')).toMatchObject({ back: true });
    m = connectStages(m, 'a', 'end');
    expect(m.stages[0].next.find((t) => t.to === 'end')).toMatchObject({ back: false });
    // twice is once
    expect(connectStages(m, 'a', 'end')).toBe(m);

    const choice = addStage(m, 'choice', 'Pick');
    const c = connectStages(connectStages(choice.model, choice.id, 'a'), choice.id, 'b');
    expect(c.stages.find((s) => s.id === choice.id)!.options.map((o) => [o.to, o.label])).toEqual([
      ['a', 'A'],
      ['b', 'B'],
    ]);

    const loop = addStage(m, 'loop', 'Round');
    const l = connectStages(loop.model, loop.id, 'b');
    expect(l.stages.find((s) => s.id === loop.id)!.body).toBe('b');
    expect(disconnectStages(l, loop.id, 'b').stages.find((s) => s.id === loop.id)!.body).toBe('');
  });

  it('renames a stage with every reference and refuses taken ids', () => {
    const m = renameStage(model(), 'b', 'review')!;
    expect(m.stages[0].next[0].to).toBe('review');
    expect(renameStage(model(), 'b', 'a')).toBeNull();
    expect(renameStage(model(), 'b', 'not valid')).toBeNull();
    expect(renameStage(model(), 'a', 'first')!.start).toBe('first');
  });

  it('removes a stage and joins its neighbours', () => {
    const m = removeStage(model(), 'b');
    expect(m.stages.map((s) => s.id)).toEqual(['a', 'end']);
    expect(m.stages[0].next).toEqual([{ to: 'end', label: '', back: false, end: '' }]);
    expect(removeStage(model(), 'a').start).toBe('b');
    const one = normalizeProcess({ title: 'x', stages: [{ id: 'only' }] })!;
    expect(removeStage(one, 'only')).toBe(one);
  });

  it('changes the kind of a stage and keeps its ways', () => {
    const st = changeStageKind(model().stages[0], 'choice');
    expect(st.kind).toBe('choice');
    expect(st.steps).toEqual([]);
    expect(st.var).toBe('a');
    expect(st.next[0].to).toBe('b');
    expect(changeStageKind(blankStage('x', 'steps', 'X'), 'end').next).toEqual([]);
  });

  it('makes stage ids from any text, also long runs of dashes', () => {
    expect(freeStageId(model(), '--Neue Stufe!--')).toBe('Neue-Stufe');
    expect(freeStageId(model(), 'a')).toBe('a-2');
    expect(freeStageId(model(), '-'.repeat(50000))).toBe('stage');
  });

  it('finds free step ids across the model and moves stages', () => {
    expect(freeStepId(model())).toBe('s2');
    expect(moveStage(model(), 'b', -1).stages.map((s) => s.id)).toEqual(['b', 'a', 'end']);
    expect(moveStage(model(), 'a', -1).stages.map((s) => s.id)).toEqual(['a', 'b', 'end']);
  });
});
