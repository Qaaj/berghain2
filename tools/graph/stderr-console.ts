// Imported first by the MCP server: on stdio, stdout carries only protocol messages, so anything that logs (the
// evaluator, providers, a stray console.log) goes to stderr instead.
const toStderr = (...args: unknown[]) => console.error(...args);
console.log = toStderr;
console.info = toStderr;
console.warn = toStderr;
console.debug = toStderr;

export {};
