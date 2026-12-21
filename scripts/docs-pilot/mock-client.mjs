// A stand-in for the SDK client, for running the whole pipeline without API
// calls. It reads the root page, then the case's first expected page if that
// page exists in the docs it was given, and answers from the case's
// expectations only when it found that page. On docs that lack the page it
// answers "not covered", so a mock run shows the shape of the result a real
// run produces when one doc version is missing a page.
let nextId = 0;
const id = () => `toolu_mock_${++nextId}`;

function lastToolResults(messages) {
  const last = messages[messages.length - 1];
  return Array.isArray(last.content) ? last.content.filter((b) => b.type === 'tool_result') : [];
}

function sampleFact(alternatives) {
  return alternatives[0]
    .replace(/\\b/g, '')
    .replace(/\\\./g, '.')
    .replace(/\[-_ \]/g, '-');
}

export function createMockClient(cases) {
  const byPrompt = new Map(cases.map((c) => [c.prompt, c]));
  const create = async (params) => {
    const testCase = byPrompt.get(params.messages[0].content);
    const usesDocs = params.tools.some((t) => t.name === 'read_page');
    const readCalls = params.messages.filter(
      (m) => m.role === 'assistant' && m.content.some((b) => b.type === 'tool_use' && b.name === 'read_page')
    ).length;
    const target = testCase.expect.pages.find((p) => p !== '/') ?? '/';
    const response = (content) => ({
      model: params.model,
      stop_reason: 'tool_use',
      content,
      usage: { input_tokens: 1000, output_tokens: 100, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    });

    if (usesDocs && readCalls === 0) {
      return response([{ type: 'tool_use', id: id(), name: 'read_page', input: { path: '/' } }]);
    }
    if (usesDocs && readCalls === 1 && target !== '/') {
      return response([{ type: 'tool_use', id: id(), name: 'read_page', input: { path: target } }]);
    }
    const found = !usesDocs || target === '/' || !lastToolResults(params.messages).some((r) => r.is_error);
    const input = found
      ? {
          answer: testCase.expect.facts.map(sampleFact).join('. '),
          verdict: [testCase.expect.verdict].flat()[0],
          entry_point: usesDocs ? target : 'none',
          pages_cited: usesDocs ? [target] : [],
        }
      : {
          answer: 'The documentation does not cover this.',
          verdict: 'not_covered',
          entry_point: 'none',
          pages_cited: [],
        };
    return response([{ type: 'tool_use', id: id(), name: 'submit_answer', input }]);
  };
  return { beta: { messages: { create } } };
}
