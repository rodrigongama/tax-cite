// promptfoo custom provider: a judge model checks one answer against the texts
// of the sources it cites (faithfulness). Uses the TaxCite LlmGateway, so it
// needs the compiled code (`npm run build`).
//
// Options (in the provider's `config` in faithfulness.yaml):
//   model      alias from src/llm/models.ts (default: claude-sonnet-5.5)
//   reasoning  reasoning level sent to the model, e.g. low (default: provider's)

try {
  process.loadEnvFile('.env'); // OPENROUTER_API_KEY, if the file exists
} catch {
  // no .env: the gateway falls back to the local Ollama
}

let gatewayPromise;

function getGateway() {
  gatewayPromise ??= (async () => {
    const { LlmGateway, logToFile } =
      await import('../../dist/llm/llm-gateway.js');
    const { createModels, PRICES } = await import('../../dist/llm/models.js');
    return new LlmGateway(createModels(), {
      prices: PRICES,
      recordCall: logToFile(),
    });
  })();
  return gatewayPromise;
}

export default class FaithfulnessJudge {
  constructor(options = {}) {
    this.config = options.config ?? {};
    this.providerId = options.id ?? 'taxcite-faithfulness-judge';
  }

  id() {
    return this.providerId;
  }

  async callApi(_prompt, context) {
    const { buildFaithfulnessPrompt, faithfulnessSchema } =
      await import('../../dist/answer/faithfulness.js');
    const { errorMessage } = await import('../../dist/llm/errors.js');
    const gateway = await getGateway();
    const { question, answer, sources } = context.vars;

    try {
      const result = await gateway.generateStructured(
        this.config.model ?? 'claude-sonnet-5.5',
        buildFaithfulnessPrompt(question, answer, sources),
        faithfulnessSchema,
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
        metadata: { provider: record.provider, attempts: result.attempts },
      };
    } catch (error) {
      return { error: errorMessage(error) };
    }
  }
}
