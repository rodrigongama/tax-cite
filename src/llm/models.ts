import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import {
  defaultSettingsMiddleware,
  wrapLanguageModel,
  type JSONValue,
  type LanguageModel,
} from 'ai';
import type { Price } from './llm-gateway.js';

/** Fixed for now. */
const OPENROUTER_MODELS = {
  'deepseek-v4-flash': 'deepseek/deepseek-v4-flash-0731',
  // Answer-eval comparison: a frontier model and a cheap one from another family.
  'claude-sonnet-5.5': 'anthropic/claude-sonnet-5.5',
  'gpt-5.6-luna': 'openai/gpt-5.6-luna',
} as const;

/**
 * OpenRouter routing for DeepSeek: only these two endpoints (provider/quantization
 * tags from the model's providers page), tried in this order. DeepInfra is first. Wafer was
 * left out on purpose: in the extraction eval it did not receive the schema in the prompt and
 * passed 2 of 20 cases (DeepInfra: 20 of 20). require_parameters skips
 * any endpoint that would ignore the JSON schema or the tools. Check the tags and the
 * supported parameters at openrouter.ai/api/v1/models/<model>/endpoints.
 *
 * zdr: only endpoints with zero data retention (the provider neither stores nor
 * uses the request), since client documents go through this model. OpenRouter
 * refuses the call rather than send it elsewhere: with zdr, an endpoint without
 * that policy (Alibaba, for one) gets "No endpoints found matching your data
 * policy"; DeepInfra and CoreWeave pass.
 */
export const DEEPSEEK_ROUTING = {
  order: ['deepinfra/fp8', 'coreweave/fp8'],
  only: ['deepinfra/fp8', 'coreweave/fp8'],
  allow_fallbacks: true,
  require_parameters: true,
  zdr: true,
};

/** Extra request settings per model alias (sent in the request body). */
const OPENROUTER_ROUTING: Record<string, Record<string, JSONValue>> = {
  'deepseek-v4-flash': DEEPSEEK_ROUTING,
  // Amazon Bedrock and Claude Platform on AWS do not support structured_outputs
  // for this model; require_parameters sends the call only to endpoints that do.
  'claude-sonnet-5.5': { require_parameters: true },
  'gpt-5.6-luna': { require_parameters: true },
};

const OLLAMA_MODELS = {
  'qwen3-8b-local': 'qwen3:8b',
} as const;

/**
 * One provider at a time: OpenRouter when OPENROUTER_API_KEY is set,
 * otherwise the local Ollama with its own models.
 */
export function createModels(
  env: NodeJS.ProcessEnv = process.env,
): Record<string, LanguageModel> {
  const useOpenRouter = Boolean(env.OPENROUTER_API_KEY);

  // supportsStructuredOutputs sends the Zod schema as a JSON schema response_format.
  // Without it the SDK drops the schema and only warns, so the model is not constrained.
  const provider = createOpenAICompatible(
    useOpenRouter
      ? {
          name: 'openrouter',
          baseURL: 'https://openrouter.ai/api/v1',
          apiKey: env.OPENROUTER_API_KEY,
          supportsStructuredOutputs: true,
        }
      : {
          name: 'ollama',
          baseURL: 'http://localhost:11434/v1',
          apiKey: 'ollama',
          supportsStructuredOutputs: true,
        },
  );

  const ids = useOpenRouter ? OPENROUTER_MODELS : OLLAMA_MODELS;

  const models: Record<string, LanguageModel> = {};
  for (const [alias, id] of Object.entries(ids)) {
    const routing = useOpenRouter ? OPENROUTER_ROUTING[alias] : undefined;
    models[alias] = routing
      ? wrapLanguageModel({
          model: provider(id),
          middleware: defaultSettingsMiddleware({
            settings: {
              providerOptions: { openrouter: { provider: routing } },
            },
          }),
        })
      : provider(id);
  }
  return models;
}

/** Price per 1M tokens for models that do not report their cost. Local models: zero. */
export const PRICES: Record<string, Price> = {};
