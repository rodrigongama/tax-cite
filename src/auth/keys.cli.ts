import { NestFactory } from '@nestjs/core';
import { ApiKeysService } from './api-keys.service.js';
import { parseScopes } from './client.js';
import { KeysModule } from './keys.module.js';

// Manages API keys.
//
//   npm run keys -- create --name "Escritório X" --scopes legislation:read,answer,extract,documents:upload --consent-by "Ana Souza, sócia" [--expires 2027-12-31]
//   npm run keys -- list
//   npm run keys -- revoke <id>
//
// The whole key is printed once, on create; only its id and hash are stored.
// Revoking stops the key at once and deletes the documents it uploaded.

const [command, ...args] = process.argv.slice(2);
const option = (name: string) => {
  const at = args.indexOf(`--${name}`);
  return at === -1 ? undefined : args[at + 1];
};

const app = await NestFactory.createApplicationContext(KeysModule, {
  logger: ['error', 'warn'],
});
const keys = app.get(ApiKeysService);
try {
  if (command === 'create') {
    const expires = option('expires');
    const { id, key } = await keys.create({
      name: option('name') ?? '',
      scopes: parseScopes(option('scopes') ?? ''),
      consentBy: option('consent-by'),
      expiresAt: expires ? new Date(`${expires}T23:59:59Z`) : undefined,
    });
    console.log(
      `Key ${id} created. Give it to the client now; it is not shown again:\n\n${key}\n`,
    );
  } else if (command === 'list') {
    console.table(
      (await keys.list()).map((k) => ({
        id: k.id,
        name: k.name,
        scopes: k.scopes.join(','),
        consent: k.consentBy ?? '',
        expires: k.expiresAt?.toISOString().slice(0, 10) ?? '',
        revoked: k.revokedAt?.toISOString().slice(0, 10) ?? '',
      })),
    );
  } else if (command === 'revoke' && args[0]) {
    const { documents, reviews } = await keys.revoke(args[0]);
    console.log(
      `Key ${args[0]} revoked; ${documents} document(s) and ${reviews} review(s) deleted.`,
    );
  } else {
    console.error(
      'Usage: npm run keys -- create --name N --scopes a,b [--consent-by WHO] [--expires YYYY-MM-DD] | list | revoke <id>',
    );
    process.exitCode = 1;
  }
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
} finally {
  await app.close();
}
