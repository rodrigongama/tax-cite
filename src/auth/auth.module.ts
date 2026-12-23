import { Module } from '@nestjs/common';
import { AuthenticationModule } from '@nestjs/authentication';
import { ApiKeyAuth } from './api-key.auth.js';

/**
 * API keys only: no sign-in, sessions or tokens, so nothing is kept in memory.
 * The module's guard is global: a route either opens itself with `@Public()`
 * or `@Authenticate({ optional: true })`, or needs a key.
 */
@Module({
  imports: [AuthenticationModule.forRoot({})],
  providers: [ApiKeyAuth],
  exports: [ApiKeyAuth],
})
export class AuthModule {}
