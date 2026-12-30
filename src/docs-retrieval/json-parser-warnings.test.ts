import { parseJsonGuide } from './json-parser';

it('gives no warning for a valid guide with a toggle step that has no targetstate', () => {
  const result = parseJsonGuide(
    JSON.stringify({
      id: 'rows',
      title: 'Open a row',
      blocks: [
        { type: 'interactive', action: 'button', reftarget: 'button[aria-expanded="false"]', content: 'Open the row' },
      ],
    })
  );

  expect(result.isValid).toBe(true);
  expect(result.warnings).toEqual([]);
});
