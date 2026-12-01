import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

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
});
