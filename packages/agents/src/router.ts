/**
 * Hybrid Local/BYOK LLM Router.
 * Directs sensitive private merchant financial/PII data to local Ollama/vLLM inference,
 * and complex public copywriting/reasoning to Bring-Your-Own-Key cloud providers.
 */

export interface LLMTask {
  isPrivateMerchantData: boolean;
  requiresComplexReasoning: boolean;
  provider?: 'anthropic' | 'openai' | 'gemini' | 'groq' | 'local_ollama';
}

export type LLMDestination = 'local_ollama' | 'cloud_byok';

export class LLMRouter {
  static readonly SUPPORTED_PROVIDERS = ['anthropic', 'openai', 'gemini', 'groq'] as const;

  /**
   * Routes prompt request based on privacy classification and reasoning complexity.
   */
  static routePrompt(task: LLMTask): LLMDestination {
    if (task.isPrivateMerchantData) {
      return 'local_ollama';
    }
    return task.requiresComplexReasoning ? 'cloud_byok' : 'local_ollama';
  }

  /**
   * Scrubs and masks sensitive API keys for secure logging and storage.
   */
  static maskApiKey(rawKey: string): string {
    if (!rawKey || rawKey.length < 12) return '***';
    return rawKey.slice(0, 7) + '...' + rawKey.slice(-4);
  }
}
