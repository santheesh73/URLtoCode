// Runs one job in its own process, so a page that hangs or crashes the tool cannot stop the server.
import { UserError } from './net.js';
import { recreate } from './pipeline.js';

process.once('disconnect', () => process.exit(1));
process.once('message', async ({ url, options }) => {
  let result;
  try {
    await recreate(url, options, (message) => process.send({ log: message }));
    result = { done: true };
  } catch (error) {
    if (!(error instanceof UserError)) console.error(error);
    result = { error: error instanceof UserError ? error.message : `Unexpected error: ${error.message.split('\n')[0]}` };
  }
  process.send(result, () => process.exit(0));
});
