import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module.js';
import {
  documentBodyParser,
  parseCorsOrigins,
  parseTrustProxy,
} from './http-config.js';

// Carrega o .env se existir (chaves ficam fora do Git).
try {
  process.loadEnvFile();
} catch {
  // sem .env: segue com as variáveis do ambiente
}

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  // SIGTERM (a deploy) runs the shutdown hooks, which send the last traces.
  app.enableShutdownHooks();
  // Behind proxies, req.ip comes from X-Forwarded-For. The rate limit prefers
  // CF-Connecting-IP (src/client-ip.ts) and uses req.ip only without it.
  app.set('trust proxy', parseTrustProxy(process.env.TRUST_PROXY));
  app.use('/documents', documentBodyParser());
  // Only the UI's origin may call the API from a browser. Unset: no CORS.
  const origins = parseCorsOrigins(process.env.CORS_ORIGIN);
  if (origins.length > 0) {
    app.enableCors({ origin: origins, methods: ['GET', 'POST', 'DELETE'] });
  }
  await app.listen(process.env.PORT ?? 3000);
}
await bootstrap();
