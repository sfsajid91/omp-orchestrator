import type { TaskArtifact } from './types.js';

/**
 * Strips ANSI escape sequences and terminal formatting codes from string.
 */
export function stripAnsi(str: string): string {
  const pattern =
    // biome-ignore lint/suspicious/noControlCharactersInRegex: ansi escape codes require control characters
    /[\u001B\u009B][[\]()#;?]*(?:(?:(?:(?:;[-a-zA-Z\d\\/#&.:=?%_~_]+)*|[a-zA-Z\d]+(?:;[-a-zA-Z\d\\/#&.:=?%_~_]+)*)?\u0007)|(?:(?:\d{1,4}(?:;\d{0,4})*)?[\dA-PR-TZcf-nq-uy=><~]))/g;
  return str.replace(pattern, '');
}

/**
 * Extracts the content between <HERDR_RESULT> and </HERDR_RESULT> tags.
 * If no tags are found, returns the raw text if fallback is enabled or null.
 */
export function extractEnvelope(output: string, fallbackToRaw = false): string | null {
  const clean = stripAnsi(output);
  const startTag = '<HERDR_RESULT>';
  const endTag = '</HERDR_RESULT>';

  const startIdx = clean.lastIndexOf(startTag);
  if (startIdx === -1) {
    return fallbackToRaw ? clean.trim() : null;
  }

  const afterStart = clean.slice(startIdx + startTag.length);
  const endIdx = afterStart.indexOf(endTag);
  if (endIdx === -1) {
    return fallbackToRaw ? afterStart.trim() : null;
  }

  return afterStart.slice(0, endIdx).trim();
}

/**
 * Parses envelope text into a clean summary and structured artifacts.
 */
export function parseResultEnvelope(
  output: string,
  fallbackToRaw = false,
): { summary: string; artifacts: TaskArtifact[] } | null {
  const extracted = extractEnvelope(output, fallbackToRaw);
  if (extracted === null) {
    return null;
  }

  const artifacts: TaskArtifact[] = [];
  let summary = extracted;

  // Check if envelope content is a direct JSON payload
  const trimmed = extracted.trim();
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed === 'object' && parsed !== null) {
        if (typeof parsed.summary === 'string') {
          summary = parsed.summary;
        }
        if (Array.isArray(parsed.artifacts)) {
          for (const item of parsed.artifacts) {
            if (item && typeof item === 'object' && typeof item.name === 'string') {
              artifacts.push({
                name: item.name,
                type: item.type || 'json',
                path: item.path,
                content: item.content,
                sizeBytes: item.sizeBytes,
              });
            }
          }
        } else if (parsed.files && typeof parsed.files === 'object') {
          artifacts.push({
            name: 'files',
            type: 'json',
            content: parsed.files,
          });
        }
      }
    } catch {
      // Plain text fallback
    }
  }

  return {
    summary,
    artifacts,
  };
}

/**
 * Sanitizes human-facing title into a valid Herdr internal agent name.
 */
export function sanitizeAgentName(title: string): string {
  const base = title
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 20);

  const prefix = /^[a-z]/.test(base) ? base : `worker-${base}`;
  const suffix = Math.floor(Math.random() * 65536)
    .toString(16)
    .padStart(4, '0');

  return `${prefix}-${suffix}`;
}

/**
 * Creates a clean default tab title from a prompt if none provided.
 */
export function createDefaultTitle(prompt: string): string {
  const singleLine = prompt
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return singleLine.slice(0, 48) || 'delegated worker';
}
