import './env';
import type { Server } from 'node:http';
import { connectToServer, disconnectFromServer } from '@justreadcomics/shared-node/dist/db/conn';
import { logError, logFatal, logInfo } from '@justreadcomics/shared-node/dist/util/logger';
import { app } from './app';

process.on('uncaughtException', (err) => {
  logFatal(err, 'uncaught exception');
  process.exit(1);
});

const start = async () => {
  await connectToServer();
  const port = Number(process.env.SERVER_PORT) || 8090;
  // Express 5 hands listen errors (port in use) to this callback; reject so start() fails loudly.
  const server = await new Promise<Server>((resolve, reject) => {
    const s = app.listen(port, (err?: Error) => (err ? reject(err) : resolve(s)));
  });
  logInfo(`API listening on ${port}`);

  let stopping = false;
  const stop = (signal: string) => {
    if (stopping) return;
    stopping = true;
    logInfo(`${signal}: shutting down`);
    server.close((closeErr) => {
      if (closeErr) logError(closeErr, 'closing the HTTP server failed');
      disconnectFromServer().then(
        () => process.exit(closeErr ? 1 : 0),
        (dbErr) => {
          logError(dbErr, 'closing the database connection failed');
          process.exit(1);
        }
      );
    });
  };
  process.on('SIGTERM', () => stop('SIGTERM'));
  process.on('SIGINT', () => stop('SIGINT'));
};

start().catch((err) => {
  logFatal(err, 'API failed to start');
  process.exit(1);
});
