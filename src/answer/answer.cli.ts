import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module.js';
import { AnswerService, REVIEW_NOTE } from './answer.service.js';

// Run with `npm run answer -- "your question"`. Retrieves the sources, asks the
// model for a cited answer and prints it, or the refusal.
const question = process.argv.slice(2).join(' ').trim();
if (!question) {
  console.error('Usage: npm run answer -- "your question"');
  process.exit(1);
}

const app = await NestFactory.createApplicationContext(AppModule, {
  logger: ['error', 'warn'],
});
try {
  const result = await app.get(AnswerService).answer(question);
  console.log(
    `[${result.status}]${result.model ? ` (${result.model})` : ''}\n`,
  );
  console.log(result.text + '\n');
  for (const s of result.sources) {
    console.log(
      `${s.id}: ${s.citation}${s.cited ? ' (cited in the question)' : ''}`,
    );
  }
  for (const c of result.citations) {
    console.log(`citation "${c.raw}": ${c.status}`);
  }
  if (result.invalidSourceIds) {
    console.log(
      `dropped invalid source ids: ${result.invalidSourceIds.join(', ')}`,
    );
  }
  if (result.status === 'answered') console.log(`\n${REVIEW_NOTE}`);
} finally {
  await app.close();
}
