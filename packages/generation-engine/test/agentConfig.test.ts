import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseStream } from '../src/analysis/jsonl';

const configPath = resolve(__dirname, '../../../.kiro/agents/storybook-analyst.json');
const config = JSON.parse(readFileSync(configPath, 'utf8')) as {
  prompt: string;
  tools: unknown;
  includeMcpJson: unknown;
  includePowers: unknown;
  permissions: { rules: Array<{ capability: string; effect: string }> };
};

describe('storybook-analyst agent configuration', () => {
  it('grants no tools, MCP or powers', () => {
    expect(config.tools).toEqual([]);
    expect(config.includeMcpJson).toBe(false);
    expect(config.includePowers).toBe(false);
  });

  it.each(['fs_write', 'shell', 'web_fetch', 'web_search', 'mcp', 'subagent'])('denies %s', (capability) => {
    expect(config.permissions.rules.some((r) => r.capability === capability && r.effect === 'deny')).toBe(true);
  });

  it('names the agent schema version and the story_text input block', () => {
    expect(config.prompt).toContain('storybook-analysis.agent.v1');
    expect(config.prompt).toContain('<story_text>');
  });

  it('does not ask for sentence text in the output schema', () => {
    const schema = config.prompt.slice(config.prompt.indexOf('SCHEMA\n'), config.prompt.indexOf('ENTITIES\n'));
    expect(schema).not.toMatch(/"text"\s*:/);
  });

  it('has exactly the six deny rules and no allow rules', () => {
    const deny = config.permissions.rules.filter((r) => r.effect === 'deny').map((r) => r.capability).sort();
    expect(deny).toEqual(['fs_write', 'mcp', 'shell', 'subagent', 'web_fetch', 'web_search']);
    expect(config.permissions.rules.every((r) => r.effect === 'deny')).toBe(true);
  });

  it('the captured real run contains no tool-call events', () => {
    const bytes = readFileSync(resolve(__dirname, 'fixtures/storybook-intelligence/captured-real-run.jsonl'));
    const { events } = parseStream([new Uint8Array(bytes)], 10_000_000);
    expect(events.length).toBeGreaterThan(100);
    const kinds = new Set<string>();
    for (const e of events as Array<{ type?: string; data?: { update?: { sessionUpdate?: string } } }>) {
      expect(String(e.type)).not.toMatch(/tool/i);
      const k = e.data?.update?.sessionUpdate;
      if (k) kinds.add(k);
    }
    expect([...kinds].filter((k) => /tool/i.test(k))).toEqual([]);
  });
});
