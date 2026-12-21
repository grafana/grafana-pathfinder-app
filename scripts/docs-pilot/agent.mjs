const MAX_TURNS = 14;
const ROOT_PAGE = '/';

// Models whose refusals the API can retry server-side. A run the fallback served
// is recorded and kept out of the headline numbers, because a different model
// answered it.
const SERVER_FALLBACK_MODELS = new Set(['claude-opus-5-5', 'claude-sonnet-5-5']);

const READ_PAGE_TOOL = {
  name: 'read_page',
  description:
    'Read one page of the Interactive learning documentation site. Pass a site path such as "/" or "/getting-started/". An anchor after # is ignored; the whole page is returned. Every page ends with the site navigation.',
  input_schema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Site path of the page, for example "/" or "/block-editor/".' },
    },
    required: ['path'],
    additionalProperties: false,
  },
  strict: true,
};

const SUBMIT_TOOL = {
  name: 'submit_answer',
  description: 'Submit your final answer for the user. Call it exactly once, when you are done.',
  input_schema: {
    type: 'object',
    properties: {
      answer: {
        type: 'string',
        description: 'The answer to send the user, including any steps, links, values, or limits they need.',
      },
      verdict: {
        type: 'string',
        enum: ['yes', 'no', 'not_covered'],
        description:
          "The short answer to the user's question: yes, no, or not_covered when the documentation doesn't say.",
      },
      entry_point: {
        type: 'string',
        description:
          'The documentation page where the user should start, as a site path such as "/automate/", or "none" if the documentation does not cover it.',
      },
      pages_cited: {
        type: 'array',
        items: { type: 'string' },
        description: 'Site paths of the pages your answer relies on.',
      },
    },
    required: ['answer', 'verdict', 'entry_point', 'pages_cited'],
    additionalProperties: false,
  },
  strict: true,
};

const DOCS_SYSTEM = `You answer a Grafana user's question about Interactive learning, a Grafana app plugin.

The only source you may use is the plugin's public documentation site. Read it with the read_page tool, starting at "${ROOT_PAGE}". Follow links between pages as a reader of the site would. Base every claim on what the pages say. If the documentation doesn't say whether something is possible, say so instead of guessing.

When you are done, call submit_answer exactly once.`;

const NO_DOCS_SYSTEM = `You answer a Grafana user's question about Interactive learning, a Grafana app plugin, from what you already know. You can't read any documentation. If you don't know whether something is possible, say so instead of guessing.

When you are done, call submit_answer exactly once.`;

export function normalizePage(value) {
  if (typeof value !== 'string') {
    return '';
  }
  let page = value.trim().split('#')[0];
  page = page.replace(/^https?:\/\/[^/]+/i, '').replace(/^\/docs\/plugins\/grafana-pathfinder-app\/latest/i, '');
  if (!page.startsWith('/')) {
    page = `/${page}`;
  }
  if (!page.endsWith('/')) {
    page = `${page}/`;
  }
  return page.replace(/\/{2,}/g, '/');
}

function addUsage(total, usage) {
  if (!usage) {
    return;
  }
  total.input += usage.input_tokens ?? 0;
  total.output += usage.output_tokens ?? 0;
  total.cacheWrite += usage.cache_creation_input_tokens ?? 0;
  total.cacheRead += usage.cache_read_input_tokens ?? 0;
}

function fallbackRan(response) {
  return (response.usage?.iterations ?? []).some((entry) => entry.type === 'fallback_message');
}

export async function runAgent({ client, model, effort, corpus, prompt }) {
  const useDocs = corpus.size > 0;
  const tools = useDocs ? [READ_PAGE_TOOL, SUBMIT_TOOL] : [SUBMIT_TOOL];
  const messages = [{ role: 'user', content: prompt }];
  const usage = { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 };
  const pagesRead = [];
  const result = { usage, pagesRead, turns: 0, answer: null, outcome: 'incomplete', fallbackRan: false, servedBy: [] };
  let nudged = false;

  while (result.turns < MAX_TURNS) {
    result.turns += 1;
    const response = await client.beta.messages.create({
      model,
      max_tokens: 16000,
      system: useDocs ? DOCS_SYSTEM : NO_DOCS_SYSTEM,
      tools,
      messages,
      output_config: { effort },
      cache_control: { type: 'ephemeral' },
      ...(SERVER_FALLBACK_MODELS.has(model)
        ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' }
        : {}),
    });
    addUsage(usage, response.usage);
    result.servedBy.push(response.model);
    result.fallbackRan ||= fallbackRan(response);

    if (response.stop_reason === 'refusal') {
      result.outcome = 'refusal';
      result.refusal = response.stop_details ?? null;
      return result;
    }
    if (response.stop_reason === 'max_tokens') {
      result.outcome = 'max_tokens';
      return result;
    }

    messages.push({ role: 'assistant', content: response.content });
    if (response.stop_reason === 'pause_turn') {
      continue;
    }

    const calls = response.content.filter((block) => block.type === 'tool_use');
    if (calls.length === 0) {
      if (nudged) {
        result.outcome = 'no_answer';
        return result;
      }
      nudged = true;
      messages.push({ role: 'user', content: 'Call submit_answer with your final answer.' });
      continue;
    }

    const toolResults = [];
    for (const call of calls) {
      if (call.name === 'submit_answer' && !result.answer) {
        result.answer = call.input;
        toolResults.push({ type: 'tool_result', tool_use_id: call.id, content: 'Answer received.' });
      } else if (call.name === 'read_page' && useDocs) {
        const page = normalizePage(call.input?.path);
        const text = corpus.get(page);
        if (text) {
          pagesRead.push(page);
          toolResults.push({ type: 'tool_result', tool_use_id: call.id, content: text });
        } else {
          toolResults.push({
            type: 'tool_result',
            tool_use_id: call.id,
            content: `No page at ${page}. Use the links in the site navigation.`,
            is_error: true,
          });
        }
      } else {
        toolResults.push({ type: 'tool_result', tool_use_id: call.id, content: 'Unknown tool.', is_error: true });
      }
    }
    if (result.answer) {
      result.outcome = 'answered';
      return result;
    }
    messages.push({ role: 'user', content: toolResults });
  }
  result.outcome = 'turn_limit';
  return result;
}
