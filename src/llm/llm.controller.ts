import {
  BadGatewayException,
  BadRequestException,
  Body,
  Controller,
  Get,
  Post,
  ServiceUnavailableException,
} from '@nestjs/common';
import { UnknownModelError, errorMessage } from './errors.js';
import { LlmGateway } from './llm-gateway.js';

@Controller('llm')
export class LlmController {
  constructor(private readonly gateway: LlmGateway) {}

  @Get('models')
  models() {
    return { models: this.gateway.listModels() };
  }

  @Post('generate')
  async generate(@Body() body: { model?: string; prompt?: string }) {
    const { model, prompt } = body ?? {};
    if (!model || !prompt) {
      throw new BadRequestException('Send "model" and "prompt".');
    }

    this.assertConfigured();

    try {
      return await this.gateway.generate(model, prompt);
    } catch (error) {
      if (error instanceof UnknownModelError) {
        throw new BadRequestException(error.message);
      }
      throw new BadGatewayException(errorMessage(error));
    }
  }

  @Post('compare')
  async compare(@Body() body: { prompt?: string; models?: string[] }) {
    const { prompt, models } = body ?? {};
    if (!prompt) throw new BadRequestException('Send "prompt".');
    if (
      models !== undefined &&
      (!Array.isArray(models) || !models.every((m) => typeof m === 'string'))
    ) {
      throw new BadRequestException('"models" must be a list of model names.');
    }
    this.assertConfigured();
    return { results: await this.gateway.compare(prompt, models) };
  }

  private assertConfigured() {
    if (this.gateway.listModels().length === 0) {
      throw new ServiceUnavailableException(
        'No models configured. Set OPENROUTER_API_KEY in .env.',
      );
    }
  }
}
