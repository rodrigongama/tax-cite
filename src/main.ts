import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module.js';
import { parseCorsOrigins, parseTrustProxy } from './http-config.js';

// Carrega o .env se existir (chaves ficam fora do Git).
try {
  process.loadEnvFile();
} catch {
  // sem .env: segue com as variáveis do ambiente
}

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  // Behind a proxy (Render, Vercel), the client IP comes from X-Forwarded-For.
  // Without this, every request would share the proxy's IP in the rate limit.
  app.set('trust proxy', parseTrustProxy(process.env.TRUST_PROXY));
  // Only the UI's origin may call the API from a browser. Unset: no CORS.
  const origins = parseCorsOrigins(process.env.CORS_ORIGIN);
  if (origins.length > 0) {
    app.enableCors({ origin: origins, methods: ['GET', 'POST'] });
  }
  await app.listen(process.env.PORT ?? 3000);
}
await bootstrap();
