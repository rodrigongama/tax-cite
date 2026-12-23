import { NestFactory } from '@nestjs/core';
import { McpStdioLogger, McpStdioServer } from '@nestjs/mcp';
import { StdioModule } from './mcp/stdio.module.js';

// TaxCite's MCP server over stdio: `node --env-file-if-exists=.env
// dist/mcp-stdio.js`, started by the client. stdout carries the protocol, so
// logs go to stderr (McpStdioLogger).
const app = await NestFactory.createApplicationContext(StdioModule, {
  logger: new McpStdioLogger(),
});
await app.get(McpStdioServer).listen();
await app.close();
