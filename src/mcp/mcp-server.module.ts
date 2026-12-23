import { Module } from '@nestjs/common';
import { ToolsModule } from '../tools/tools.module.js';
import { TaxCiteMcp } from './taxcite.mcp.js';

/** The providers the MCP module scans for tools, resources and prompts. */
@Module({ imports: [ToolsModule], providers: [TaxCiteMcp] })
export class McpServerModule {}
