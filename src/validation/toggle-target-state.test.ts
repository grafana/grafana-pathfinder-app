import { clickToTargetState } from '../interactive-engine/action-handlers/toggle-click';
import { parseTargetState } from '../lib/dom/toggle-state';
import { validateGuide as validate, type ValidationOptions } from './validate-guide';
import { looksLikeToggleTarget } from './toggle-target-state';

const validateGuide = (guide: unknown, options: ValidationOptions = {}) =>
  validate(guide, { adviseToggleState: true, ...options });
const guideWith = (blocks: unknown[]) => ({ id: 'test', title: 'Test', blocks });
const step = (fields: Record<string, unknown>) => ({ type: 'interactive', content: 'Open it', ...fields });

const TOGGLE = 'button[aria-expanded="false"]';
const suggestionFor = (reftarget: string) =>
  /"targetstate": "([^"]+)"/.exec(
    validateGuide(guideWith([step({ action: 'button', reftarget })])).warnings[0]!.message
  )?.[1];

describe('toggle without targetstate', () => {
  it.each(['button', 'highlight'])('advises on a toggle-shaped %s step and still accepts the guide', (action) => {
    const result = validateGuide(guideWith([step({ action, reftarget: TOGGLE })]));

    expect(result.isValid).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]!.path).toEqual(['blocks', 0, 'targetstate']);
    expect(result.warnings[0]!.message).toContain('blocks[0].targetstate');
    expect(result.warnings[0]!.message).toContain('"targetstate": "aria-expanded:true"');
  });

  it.each([
    ['button[aria-expanded="true"]', 'aria-expanded:false'],
    ["button[aria-pressed='true']", 'aria-pressed:false'],
    ['button[aria-expanded=true]', 'aria-expanded:false'],
    ['button[aria-expanded="false"]', 'aria-expanded:true'],
    ['button[aria-pressed="false"]', 'aria-pressed:true'],
    ['button[aria-expanded]', 'aria-expanded:true'],
    ['button[aria-pressed]', 'aria-pressed:true'],
    ['button:not([aria-expanded="true"])', 'aria-expanded:true'],
    ['button[aria-selected="true"]', 'aria-selected:true'],
    ['button[aria-label="Collapse row"]', 'true'],
    ['li[aria-expanded="true"] button', 'aria-expanded:true'],
    ['li[aria-expanded="true"] > button[aria-label="Expand row"]', 'aria-expanded:true'],
    ['li[aria-expanded="true"] button[aria-pressed="false"]', 'aria-pressed:true'],
    ['li[aria-expanded="false"] button[aria-expanded="true"]', 'aria-expanded:false'],
    ['li:has(button[aria-expanded="true"])', 'aria-expanded:true'],
    ['button:is([aria-expanded="true"])', 'aria-expanded:false'],
    ['button:where(.nav[aria-pressed="true"])', 'aria-pressed:false'],
    ['button:is( [aria-expanded="true"] )', 'aria-expanded:false'],
    ['button:where( .nav[aria-pressed="true"] )', 'aria-pressed:false'],
    ['button:is( li[aria-expanded="true"] * )', 'aria-expanded:true'],
    ['button:not(:is([aria-expanded="true"]))', 'aria-expanded:true'],
    ['button:is(li[aria-expanded="true"] *)', 'aria-expanded:true'],
    ['button[aria-expanded="true"]:contains("Add (new) panel > here")', 'aria-expanded:false'],
    ['button[aria-label="Query options [A]"][aria-expanded="true"]', 'aria-expanded:false'],
  ])('suggests the state that a click on %s leads to: %s', (reftarget, suggestion) => {
    expect(suggestionFor(reftarget)).toBe(suggestion);
  });

  it('suggests a state that makes the step click an open control one time', async () => {
    const reftarget = 'button[aria-expanded="true"]';
    const button = document.createElement('button');
    button.setAttribute('aria-expanded', 'true');
    const click = jest.fn(() => button.setAttribute('aria-expanded', 'false'));
    button.addEventListener('click', click);
    expect(button.matches(reftarget)).toBe(true);

    await clickToTargetState(button, parseTargetState(suggestionFor(reftarget))!, async () => {});

    expect(click).toHaveBeenCalledTimes(1);
  });

  it('stays an advisory in strict mode', () => {
    const result = validateGuide(guideWith([step({ action: 'button', reftarget: TOGGLE })]), { strict: true });

    expect(result.isValid).toBe(true);
    expect(result.warnings).toHaveLength(1);
  });

  it('names a step nested in a section and in a conditional branch', () => {
    const toggle = step({ action: 'button', reftarget: TOGGLE });
    const result = validateGuide(
      guideWith([
        { type: 'section', title: 'Rows', blocks: [toggle] },
        { type: 'conditional', conditions: ['is-admin'], whenTrue: [], whenFalse: [toggle] },
      ])
    );

    expect(result.warnings.map((warning) => warning.path)).toEqual([
      ['blocks', 0, 'blocks', 0, 'targetstate'],
      ['blocks', 1, 'whenFalse', 0, 'targetstate'],
    ]);
  });

  it.each([
    ['a declared targetstate', { action: 'button', reftarget: TOGGLE, targetstate: 'aria-expanded:true' }],
    ['the camelCase alias', { action: 'button', reftarget: TOGGLE, targetState: 'true' }],
    ['a one-way button', { action: 'button', reftarget: 'Save' }],
    ['a hover step', { action: 'hover', reftarget: TOGGLE }],
  ])('does not advise on %s', (_label, fields) => {
    expect(validateGuide(guideWith([step(fields)])).warnings).toEqual([]);
  });

  it('says nothing unless the caller asks for it', () => {
    expect(validate(guideWith([step({ action: 'button', reftarget: TOGGLE })])).warnings).toEqual([]);
  });

  it('exposes the matcher for the selector health badge', () => {
    expect(looksLikeToggleTarget(TOGGLE)).toBe(true);
    expect(looksLikeToggleTarget('Run query')).toBe(false);
  });
});
