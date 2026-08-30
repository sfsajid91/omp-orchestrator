/**
 * Strips ANSI escape sequences and terminal formatting codes from string.
 */
export function stripAnsi(str: string): string {
  // eslint-disable-next-line no-control-regex
  return str.replace(/\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g, "");
}

/**
 * Extracts the content between <HERDR_RESULT> and </HERDR_RESULT> tags.
 * If no tags are found, returns the raw text if fallback is enabled or null.
 */
export function extractEnvelope(output: string, fallbackToRaw = false): string | null {
  const clean = stripAnsi(output);
  const startTag = "<HERDR_RESULT>";
  const endTag = "</HERDR_RESULT>";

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
 * Sanitizes human-facing title into a valid Herdr internal agent name.
 */
export function sanitizeAgentName(title: string): string {
  const base = title
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 20);

  const prefix = /^[a-z]/.test(base) ? base : `worker-${base}`;
  const suffix = Math.floor(Math.random() * 65536)
    .toString(16)
    .padStart(4, "0");

  return `${prefix}-${suffix}`;
}

/**
 * Creates a clean default tab title from a prompt if none provided.
 */
export function createDefaultTitle(prompt: string): string {
  const singleLine = prompt.replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim();
  return singleLine.slice(0, 48) || "delegated worker";
}
