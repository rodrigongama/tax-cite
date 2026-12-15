import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';

// Carrega o .env se existir (chaves ficam fora do Git).
try {
  process.loadEnvFile();
} catch {
  // sem .env: segue com as variáveis do ambiente
}

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  await app.listen(process.env.PORT ?? 3000);
}
await bootstrap();
