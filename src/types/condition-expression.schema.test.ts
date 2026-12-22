import { JsonConditionalBlockSchema, JsonInteractiveBlockSchema } from './json-guide.schema';
import { conditionAlternatives, isConditionExpression, isValidConditionExpression } from './requirements.types';

const conditional = (conditions: string[]) =>
  JsonConditionalBlockSchema.safeParse({ type: 'conditional', conditions, whenTrue: [], whenFalse: [] });

describe('condition expressions', () => {
  it('splits a token into negated and plain alternatives', () => {
    expect(conditionAlternatives("!exists:[data-testid='a'] || on-page:/x")).toEqual([
      { negated: true, requirement: "exists:[data-testid='a']" },
      { negated: false, requirement: 'on-page:/x' },
    ]);
    expect(conditionAlternatives('is-admin')).toEqual([{ negated: false, requirement: 'is-admin' }]);
  });

  it.each([
    'has-datasource:Prod || Staging',
    'datasource-configured:Prod || Staging',
    'has-plugin:Logs || Metrics',
    'plugin-enabled:Logs || Metrics',
    'var-choice:a||b',
    'var-choice:Prod || Staging',
    "exists:[data-testid='a||b']",
  ])('keeps %s as one condition', (token) => {
    expect(conditionAlternatives(token)).toEqual([{ negated: false, requirement: token }]);
    expect(conditional([token]).success).toBe(true);
  });

  it('allows alternatives after a quoted selector containing escaped quotes and pipes', () => {
    const selector = String.raw`exists:[title="a\" || b"]`;
    expect(conditionAlternatives(`!${selector} || exists:#other`)).toEqual([
      { negated: true, requirement: selector },
      { negated: false, requirement: 'exists:#other' },
    ]);
  });

  it.each([
    "exists:button:contains(Don't save)",
    'exists:label:contains(24" monitor)',
    "exists:button:contains('a || b')",
    'exists:[title = "a || b"]',
  ])('keeps text within %s separate from the next alternative', (requirement) => {
    expect(conditionAlternatives(`${requirement} || exists:#backup`)).toEqual([
      { negated: false, requirement },
      { negated: false, requirement: 'exists:#backup' },
    ]);
  });

  it('still supports alternatives between guide checks', () => {
    expect(conditionAlternatives('var-a:1 || !section-completed:intro')).toEqual([
      { negated: false, requirement: 'var-a:1' },
      { negated: true, requirement: 'section-completed:intro' },
    ]);
  });

  it('recognizes only tokens that negate or offer alternatives', () => {
    expect(isConditionExpression('!is-admin')).toBe(true);
    expect(isConditionExpression('is-admin || is-editor')).toBe(true);
    expect(isConditionExpression('has-dashboard-named:Up! time')).toBe(false);
  });

  it.each(['is-admin', '!is-admin', 'is-admin || !on-page:/x', "exists:[data-testid='a']"])('accepts %s', (token) => {
    expect(isValidConditionExpression(token)).toBe(true);
    expect(conditional([token]).success).toBe(true);
  });

  it.each(['!', 'is-admin ||', '|| is-admin', '!is-amdin', 'is-admin || nope'])('rejects %s', (token) => {
    expect(isValidConditionExpression(token)).toBe(false);
    expect(conditional([token]).success).toBe(false);
  });

  it('rejects alternatives that would read guide answers on the live tab', () => {
    const result = conditional(['var-ready:true || is-admin']);
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toMatch(/separate/i);
  });

  it('names the unknown requirement inside an expression', () => {
    const result = conditional(['is-admin || is-amdin']);
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error?.issues)).toContain('is-amdin');
  });

  it('keeps step requirements to plain requirements', () => {
    const step = (requirements: string[]) =>
      JsonInteractiveBlockSchema.safeParse({
        type: 'interactive',
        action: 'button',
        reftarget: 'Save',
        content: 'Save',
        requirements,
      });
    expect(step(["exists:[data-testid='a']"]).success).toBe(true);
    expect(step(['!is-admin']).success).toBe(false);
    expect(step(['is-admin || is-editor']).success).toBe(false);
  });
});
