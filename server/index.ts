import { createApp } from './app.js';

const { app, config, cleanup } = createApp({ enablePoller: true });

const server = app.listen(config.port, '0.0.0.0', () => {
  console.log(
    `[sonora] listening on http://0.0.0.0:${config.port} (feedPoll=${config.feedPollIntervalMs}ms, maxAge=${config.feedMaxAgeHours}h, proxy=${config.ytdlpProxy ? 'on' : 'off'})`,
  );
});

let shuttingDown = false;
function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[sonora] received ${signal}, cleaning up...`);
  cleanup();
  server.close(() => {
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 5000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
