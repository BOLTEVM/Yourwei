import { describe, test, expect } from 'bun:test';
import {
  LLMRouter,
  AgentSafetyGuardrails,
  ArchitectAgent,
  CatalogerAgent,
  ShieldAgent,
  ConciergeAgent,
  ArbitratorAgent,
} from '../src';

describe('packages/agents Unit Tests', () => {
  test('LLMRouter enforces local Ollama routing for private merchant data', () => {
    expect(LLMRouter.routePrompt({ isPrivateMerchantData: true, requiresComplexReasoning: true })).toBe('local_ollama');
    expect(LLMRouter.routePrompt({ isPrivateMerchantData: false, requiresComplexReasoning: true })).toBe('cloud_byok');
  });

  test('LLMRouter masks API keys safely', () => {
    expect(LLMRouter.maskApiKey('sk-ant-1234567890abcdef')).toBe('sk-ant-...cdef');
  });

  test('AgentSafetyGuardrails enforces role limits and parameter rules', () => {
    expect(AgentSafetyGuardrails.validateToolExecution('ConciergeAgent', 'deleteStore', {}).allowed).toBe(false);
    expect(AgentSafetyGuardrails.validateToolExecution('ConciergeAgent', 'queryCatalog', {}).allowed).toBe(true);
    expect(AgentSafetyGuardrails.validateToolExecution('Admin', 'updatePrice', { newPrice: -10 }).allowed).toBe(false);
    expect(AgentSafetyGuardrails.validateToolExecution('ArbitratorAgent', 'releaseEscrow', {}).allowed).toBe(false);
    expect(AgentSafetyGuardrails.validateToolExecution('ArbitratorAgent', 'releaseEscrow', { carrierProof: 'USPS_123' }).allowed).toBe(true);
  });

  test('ArchitectAgent scaffolds layout and edge configurations', () => {
    const physical = ArchitectAgent.scaffoldStore('Pottery Shop', 'physical');
    expect(physical.theme).toBe('artisanal-minimal');
    expect(physical.navigation).toContain('Shipping');

    const service = ArchitectAgent.scaffoldStore('Dev Advisory', 'service');
    expect(service.theme).toBe('cyber-terminal');
    expect(service.navigation).toContain('Book');
  });

  test('CatalogerAgent extracts physical specs from text notes', () => {
    const notes = 'Handcrafted bowl. Weight: 350g. Dimensions: 12cm x 12cm x 8cm. Made of ceramic.';
    const parsed = CatalogerAgent.parseMerchantNotes(notes);
    expect(parsed.weight).toBe('350g');
    expect(parsed.dimensions).toEqual({ length: 12, width: 12, height: 8 });
    expect(parsed.materials).toContain('ceramic');
  });

  test('ShieldAgent runs audits and tracks security events', () => {
    const shield = new ShieldAgent();
    shield.recordAnchoredMedia('bafybei123');
    shield.recordHoneypotTrigger('10.0.0.1');

    const audit = shield.runAudit();
    expect(audit.honeypotFunctional).toBe(true);
    expect(audit.violationsDetected).toBe(0);
    expect(shield.getAnchoredCids()).toContain('bafybei123');
  });

  test('ConciergeAgent answers shopper queries without hallucination', () => {
    const res = ConciergeAgent.answerProductQuery({ title: 'Teapot', dimensions: '15cm', stockQuantity: 2 });
    expect(res).toContain('In Stock (2 available)');
  });

  test('ArbitratorAgent validates carrier delivery proofs and milestone approvals', () => {
    const arbitrator = new ArbitratorAgent();
    expect(arbitrator.validateCarrierDelivery({ carrier: 'USPS', trackingNumber: '9400111899223', status: 'DELIVERED' })).toBe(true);
    expect(arbitrator.validateCarrierDelivery({ carrier: 'USPS', trackingNumber: '9400111899223', status: 'IN_TRANSIT' })).toBe(false);
  });
});
