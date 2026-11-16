/**
 * Deterministic tool calling constraints and safety guardrails across all storefront agents.
 */
export class AgentSafetyGuardrails {
  static validateToolExecution(
    agentName: string,
    toolName: string,
    args: Record<string, any>
  ): { allowed: boolean; violation?: string } {
    // 1. ConciergeAgent is strictly read-only
    if (agentName === 'ConciergeAgent') {
      const readOnlyTools = ['queryCatalog', 'checkStock', 'getStorePolicies', 'getShippingQuote'];
      if (!readOnlyTools.includes(toolName)) {
        return {
          allowed: false,
          violation: `ConciergeAgent attempted write tool '${toolName}'`,
        };
      }
    }

    // 2. Price override validation
    if (toolName === 'updatePrice') {
      if (typeof args.newPrice === 'number' && args.newPrice < 0) {
        return {
          allowed: false,
          violation: 'Price cannot be negative',
        };
      }
    }

    // 3. Escrow release validation for Arbitrator
    if (toolName === 'releaseEscrow') {
      const hasCarrierProof = Boolean(args.carrierProof);
      const hasClientSignature = Boolean(args.clientSignature);
      if (!hasCarrierProof && !hasClientSignature) {
        return {
          allowed: false,
          violation: 'Arbitrator requires valid carrier proof or client signature',
        };
      }
    }

    return { allowed: true };
  }
}
