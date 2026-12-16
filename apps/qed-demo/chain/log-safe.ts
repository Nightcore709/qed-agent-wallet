/**
 * The one function that makes text safe to print on a log line (ASVS 5.0 V1.3.10, V16.4.1): every control character, line and paragraph
 * separator and bidirectional control (U+202A to U+202E, U+2066 to U+2069) becomes a visible \uXXXX escape, so a person's text can neither
 * end a line, start another, move the cursor nor reorder what a reader sees. Dependency-free and erasable TypeScript: the API, the supervisor
 * and the wallet service all import this one file, so there is no second copy to fall behind.
 */
export const visible = (t: string): string => t.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)
