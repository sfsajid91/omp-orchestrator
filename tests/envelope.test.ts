import { describe, expect, it } from 'bun:test';
import {
  createDefaultTitle,
  extractEnvelope,
  parseResultEnvelope,
  sanitizeAgentName,
  stripAnsi,
} from '../src/envelope.js';

describe('envelope utilities', () => {
  it('strips ANSI color codes', () => {
    const colored = '\x1B[31mError:\x1B[0m something went wrong \x1B[1;32m[OK]\x1B[0m';
    expect(stripAnsi(colored)).toBe('Error: something went wrong [OK]');
  });

  it('extracts envelope content cleanly', () => {
    const raw = `
Thinking about the problem...
<HERDR_RESULT>
The root cause was a race condition in queue.ts:42.
</HERDR_RESULT>
Extra terminal output after completion.
`;
    expect(extractEnvelope(raw)).toBe('The root cause was a race condition in queue.ts:42.');
  });

  it('returns null when no envelope tags exist without fallback', () => {
    const raw = 'No envelope tags here.';
    expect(extractEnvelope(raw, false)).toBeNull();
  });

  it('returns fallback raw content when requested', () => {
    const raw = '  Some plain output  ';
    expect(extractEnvelope(raw, true)).toBe('Some plain output');
  });

  it('parses structured JSON artifacts inside envelope', () => {
    const jsonPayload = JSON.stringify({
      summary: 'Refactored auth token validation',
      artifacts: [
        {
          name: 'auth_patch',
          type: 'patch',
          path: 'src/auth.ts',
        },
      ],
    });

    const raw = `<HERDR_RESULT>\n${jsonPayload}\n</HERDR_RESULT>`;
    const parsed = parseResultEnvelope(raw);
    expect(parsed).toBeDefined();
    expect(parsed?.summary).toBe('Refactored auth token validation');
    expect(parsed?.artifacts.length).toBe(1);
    expect(parsed?.artifacts[0]?.name).toBe('auth_patch');
    expect(parsed?.artifacts[0]?.type).toBe('patch');
  });

  it('sanitizes human titles into Herdr-safe agent names', () => {
    const name = sanitizeAgentName('Review Auth & Token Fix');
    expect(name).toMatch(/^review-auth-token-fi-[0-9a-f]{4}$/);
  });

  it('creates clean default tab titles from prompts', () => {
    const prompt = 'Find why these queue jobs\nare duplicated\tintermittently in worker.ts';
    expect(createDefaultTitle(prompt)).toBe('Find why these queue jobs are duplicated intermi');
  });
});
