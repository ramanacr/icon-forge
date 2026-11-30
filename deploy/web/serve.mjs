// Local stand-in for the web container: `node deploy/web/serve.mjs [dist/web/browser] [port]`.
import { createStaticServer } from './static-server.mjs';

const port = Number(process.argv[3] ?? 4200);
createStaticServer(process.argv[2] ?? 'dist/web/browser')
  .listen(port, '127.0.0.1', () => process.stdout.write(`Serving on http://127.0.0.1:${port}\n`));
