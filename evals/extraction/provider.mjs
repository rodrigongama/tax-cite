// promptfoo custom provider: runs one contract through the TaxCite LlmGateway.
// Needs the compiled code (`npm run build`), because it imports from dist/.
//
// Options (in the provider's `config` in promptfooconfig.yaml):
//   model      alias from src/llm/models.ts (default: deepseek-v4-flash)
//   reasoning  reasoning level sent to the model, e.g. low (default: provider's)
//   routing    OpenRouter routing for this entry, e.g. { only: [deepinfra/fp8], allow_fallbacks: false }

try {
  process.loadEnvFile('.env'); // OPENROUTER_API_KEY, if the file exists
} catch {
  // no .env: the gateway falls back to the local Ollama
}

let gatewayPromise;

function getGateway() {
  gatewayPromise ??= (async () => {
    const { LlmGateway, logToFile } = await import('../../dist/llm/llm-gateway.js');
    const { createModels, PRICES } = await import('../../dist/llm/models.js');
    return new LlmGateway(createModels(), {
      prices: PRICES,
      recordCall: logToFile(),
    });
  })();
  return gatewayPromise;
}

export default class GatewayProvider {
  constructor(options = {}) {
    this.config = options.config ?? {};
    this.providerId = options.id ?? 'taxcite-gateway';
  }

  id() {
    return this.providerId;
  }

  async callApi(_prompt, context) {
    const { buildClauseExtractionPrompt, contractClauseSchema } = await import(
      '../../dist/llm/contract-clause.js'
    );
    const { errorMessage } = await import('../../dist/llm/errors.js');
    const gateway = await getGateway();

    const model = this.config.model ?? 'deepseek-v4-flash';
    const prompt = buildClauseExtractionPrompt(context.vars.contract);

    try {
      const result = await gateway.generateStructured(
        model,
        prompt,
        contractClauseSchema,
        { reasoning: this.config.reasoning, routing: this.config.routing },
      );
      const { record } = result;
      return {
        output: JSON.stringify(result.data),
        cost: record.cost,
        latencyMs: record.ms,
        tokenUsage: {
          prompt: record.inputTokens,
          completion: record.outputTokens,
          total: (record.inputTokens ?? 0) + (record.outputTokens ?? 0),
        },
        metadata: {
          provider: record.provider,
          attempts: result.attempts,
          reasoningTokens: record.reasoningTokens,
        },
      };
    } catch (error) {
      return { error: errorMessage(error) };
    }
  }
}
