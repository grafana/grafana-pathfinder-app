import content from '../../../bundled-interactives/create-your-first-guide/content.json';
import { GuidedHandler } from '../../../interactive-engine/action-handlers/guided-handler';

it.each([
  ['Clear', 'Browse dashboards search input'],
  ['', 'Browse dashboards search input'],
  ['Clear', 'data-testid Browse dashboards search input'],
  ['', 'data-testid Browse dashboards search input'],
  ['already empty', 'Browse dashboards search input'],
])('clears the search without depending on a Clear button label (%s, %s)', async (label, testId) => {
  jest.useFakeTimers();
  const host = document.createElement('div');
  const search = document.createElement('input');
  search.dataset.testid = testId;
  search.value = label === 'already empty' ? '' : 'team';
  const clear = document.createElement('button');
  clear.textContent = label;
  clear.setAttribute('aria-label', 'Clear');
  host.append(clear, search);
  document.body.append(host);
  const controller = new AbortController();
  const handler = new GuidedHandler(null as never, { clearOwnedHighlights: jest.fn() } as never, async () => {});
  try {
    const section = content.blocks.find((block) => block.type === 'section' && block.id === 'try-the-guide');
    const guided = section?.blocks?.find((block) => block.type === 'guided' && block.id === 'preview-your-guide');
    const step = guided!.steps![0]! as {
      action: string;
      reftarget: string;
      targetvalue?: string;
      validateInput?: boolean;
    };
    expect(step.action).toBe('formfill');
    const target = await handler['findTargetElement'](step.reftarget, 'formfill');
    expect(target).toBe(search);
    let finished = false;
    const completion = handler['waitForFormfill'](
      target,
      controller.signal,
      step.targetvalue,
      undefined,
      step.validateInput
    ).then((result) => {
      finished = true;
      return result;
    });
    search.dispatchEvent(new Event('input', { bubbles: true }));
    await jest.advanceTimersByTimeAsync(3000);
    expect(finished).toBe(label === 'already empty');
    search.value = '';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    await jest.advanceTimersByTimeAsync(3000);
    expect(await completion).toBe('completed');
  } finally {
    controller.abort();
    handler.cancel();
    host.remove();
    jest.useRealTimers();
  }
});
