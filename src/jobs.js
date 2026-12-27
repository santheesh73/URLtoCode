// Starts a run in its own process and names it. Used by the web interface and the MCP server.
import { fork } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const WORKER = fileURLToPath(new URL('./worker.js', import.meta.url));

export const RUN_ID = /^[0-9]{14}-[0-9a-f]{8}$/;
export const newRunId = () => `${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}-${randomBytes(4).toString('hex')}`;

/** Runs one job. `ended` resolves with null, or with the reason why it failed. `stop(reason)` ends it early. */
export function runJob({ url, options, timeout, onLog }) {
  // Whatever a run prints goes to stderr. For the MCP server stdout is the protocol channel.
  const child = fork(WORKER, { stdio: ['ignore', 2, 2, 'ipc'] });
  let stopped = null;
  let error = 'The run stopped unexpectedly. The server log has details.';
  const stop = (reason) => {
    stopped = reason;
    child.kill();
    setTimeout(() => child.kill('SIGKILL'), 5000).unref();
  };
  const clock = setTimeout(() => stop('The run took too long and was stopped.'), timeout);
  child.on('message', (message) => {
    if (message.log) onLog(message.log);
    if (message.done) error = null;
    if (message.error) error = message.error;
  });
  child.once('error', () => {});
  const ended = new Promise((resolve) => { child.once('close', () => { clearTimeout(clock); resolve(error && (stopped ?? error)); }); });
  child.send({ url, options });
  return { ended, stop };
}
