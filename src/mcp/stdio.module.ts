import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { McpModule } from '@nestjs/mcp';
import { AuthModule } from '../auth/auth.module.js';
import { DbModule } from '../db/db.module.js';
import { mcpServerOptions } from './mcp-options.js';
import { McpServerModule } from './mcp-server.module.js';

/**
 * The MCP server over stdio, for a client that starts it on the user's
 * machine (Claude Desktop, Claude Code). No HTTP endpoint and no key: it
 * serves the public scopes (legislation, answers, contracts from PNCP);
 * uploaded documents go through the HTTP endpoint with a key.
 */
@Module({
  imports: [
    ConfigModule.forRoot(),
    DbModule,
    AuthModule,
    McpServerModule,
    McpModule.forRoot({
      ...mcpServerOptions(),
      path: false,
      include: [McpServerModule],
    }),
  ],
})
export class StdioModule {}
