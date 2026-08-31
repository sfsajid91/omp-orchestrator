import { describe, expect, it } from 'bun:test';
import {
  autoClassifyLane,
  loadLaneDefinitions,
  parseModelSelector,
  resolveRoute,
} from '../src/models.js';

describe('models & routing', () => {
  it('parses model selectors with thinking levels', () => {
    expect(parseModelSelector('google-antigravity/gemini-3.7-flash:high')).toEqual({
      model: 'google-antigravity/gemini-3.7-flash',
      thinking: 'high',
    });

    expect(parseModelSelector('anthropic/claude-3-7-sonnet', 'medium')).toEqual({
      model: 'anthropic/claude-3-7-sonnet',
      thinking: 'medium',
    });
  });

  it('classifies prompts into best-fit lanes', () => {
    expect(autoClassifyLane('Find where auth middleware is defined in src/')).toBe('fast');
    expect(autoClassifyLane('Find the root cause of this intermittent race condition')).toBe(
      'hard',
    );
    expect(autoClassifyLane('Review the current git diff for security issues')).toBe('review');
    expect(autoClassifyLane('Write an implementation plan for the migration')).toBe('plan');
    expect(autoClassifyLane('What git branch are we on?')).toBe('tiny');
  });

  it('loads lane definitions with standard defaults', () => {
    const lanes = loadLaneDefinitions();
    expect(lanes.tiny).toBeDefined();
    expect(lanes.fast).toBeDefined();
    expect(lanes.hard).toBeDefined();
    expect(lanes.review).toBeDefined();
  });

  it('resolves route following explicit model precedence', () => {
    const route = resolveRoute({
      model: 'google-antigravity/gemini-3.7-flash:high',
      lane: 'fast',
    });
    expect(route.model).toBe('google-antigravity/gemini-3.7-flash');
    expect(route.thinking).toBe('high');
    expect(route.source).toBe('explicit-model');
  });

  it('resolves route following lane precedence', () => {
    const route = resolveRoute({
      lane: 'hard',
    });
    expect(route.lane).toBe('hard');
    expect(route.role).toBe('slow');
    expect(route.source).toBe('explicit-lane');
  });
});
