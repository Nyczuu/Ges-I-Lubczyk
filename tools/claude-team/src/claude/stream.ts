/** A tool call the permission rules refused: the tool name and its command (Bash) or JSON input. */
export interface Denial { tool: string; input: string }

export type RunEvent =
  | { kind: 'init' }
  | { kind: 'activity'; text: string }
  | { kind: 'assistant-turn'; id?: string }
  | { kind: 'usage'; contextTokens: number }
  | { kind: 'result'; ok: boolean; text: string; costUsd?: number; denials?: Denial[] };

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

function parseDenials(list: unknown): Denial[] {
  if (!Array.isArray(list)) return [];
  const out: Denial[] = [];
  for (const d of list) {
    if (typeof d?.tool_name !== 'string') continue;
    const input = d.tool_input;
    out.push({
      tool: d.tool_name,
      input: typeof input?.command === 'string' ? input.command : JSON.stringify(input ?? {}),
    });
  }
  return out;
}

/**
 * Translate one stream-json line from `claude -p` into zero or more run events. */
export function parseLine(line: string): RunEvent[] {
  let obj: any;
  try {
    obj = JSON.parse(line);
  } catch {
    return [];
  }
  if (obj === null || typeof obj !== 'object') return [];

  switch (obj.type) {
    case 'system':
      return obj.subtype === 'init' ? [{ kind: 'init' }] : [];
    case 'assistant': {
      const u = obj.message?.usage ?? {};
      const events: RunEvent[] = [
        { kind: 'usage', contextTokens: num(u.input_tokens) + num(u.cache_read_input_tokens) + num(u.cache_creation_input_tokens) },
        typeof obj.message?.id === 'string' ? { kind: 'assistant-turn', id: obj.message.id } : { kind: 'assistant-turn' },
      ];
      const content = obj.message?.content;
      if (Array.isArray(content)) {
        for (const block of content) {
          if (block?.type === 'tool_use') {
            events.push({ kind: 'activity', text: `${block.name} ${JSON.stringify(block.input ?? {}).slice(0, 60)}` });
          }
        }
      }
      return events;
    }
    case 'result': {
      let text = typeof obj.result === 'string' ? obj.result : '';
      if (text.trim() === '' && typeof obj.subtype === 'string') text = `claude ended with ${obj.subtype}`;
      const ev: RunEvent = {
        kind: 'result',
        ok: obj.subtype === 'success' && !obj.is_error,
        text,
      };
      if (typeof obj.total_cost_usd === 'number') ev.costUsd = obj.total_cost_usd;
      const denials = parseDenials(obj.permission_denials);
      if (denials.length > 0) ev.denials = denials;
      return [ev];
    }
    default:
      return [];
  }
}
