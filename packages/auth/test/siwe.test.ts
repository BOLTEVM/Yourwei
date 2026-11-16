import { describe, expect, test } from 'bun:test';
import { buildSiweMessage, parseSiweMessage, parseRfc3339, SiweParseError, type SiweMessage } from '../src/index.js';

const ADDR = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266' as const;

const base: SiweMessage = {
  domain: 'studio.yourwei.store',
  address: ADDR,
  statement: 'Sign in to Yourwei.',
  uri: 'https://studio.yourwei.store',
  version: '1',
  chainId: 1,
  nonce: 'abcdef0123456789',
  issuedAt: '2026-11-09T12:00:00.000Z',
};

const SPEC_EXAMPLE = [
  'example.com wants you to sign in with your Ethereum account:',
  ADDR,
  '',
  'I accept the ExampleOrg Terms of Service: https://example.com/tos',
  '',
  'URI: https://example.com/login',
  'Version: 1',
  'Chain ID: 1',
  'Nonce: 32891756',
  'Issued At: 2021-09-30T16:25:24Z',
  'Resources:',
  '- ipfs://bafybeiemxf5abjwjbikoz4mc3a3dla6ual3jsgpdr4cjr3oz3evfyavhwq/',
  '- https://example.com/my-web2-claim.json',
].join('\n');

describe('SIWE grammar', () => {
  test('round-trips the full field set', () => {
    const full: SiweMessage = {
      ...base,
      scheme: 'https',
      expirationTime: '2026-11-09T12:10:00Z',
      notBefore: '2026-11-09T11:59:00+01:00',
      requestId: 'req-1:%20@x',
      resources: ['https://a.example/x', 'ipfs://bafy/'],
    };
    const text = buildSiweMessage(full);
    expect(parseSiweMessage(text)).toEqual(full);
    expect(buildSiweMessage(parseSiweMessage(text))).toBe(text);
  });

  test('parses the EIP-4361 spec example and rebuilds it byte for byte', () => {
    const m = parseSiweMessage(SPEC_EXAMPLE);
    expect(m.domain).toBe('example.com');
    expect(m.resources).toHaveLength(2);
    expect(buildSiweMessage(m)).toBe(SPEC_EXAMPLE);
  });

  test('statement is optional (two blank lines)', () => {
    const { statement: _s, ...noStatement } = base;
    const text = buildSiweMessage(noStatement);
    expect(text).toContain(`${ADDR}\n\n\nURI:`);
    expect(parseSiweMessage(text).statement).toBeUndefined();
  });

  test('a statement that looks like a field is still a statement', () => {
    const m = { ...base, statement: 'URI: https://evil.example' };
    expect(parseSiweMessage(buildSiweMessage(m)).uri).toBe(base.uri);
  });

  const text = buildSiweMessage(base);
  const bad: [string, string][] = [
    ['CRLF', text.replace(/\n/g, '\r\n')],
    ['trailing newline', `${text}\n`],
    ['lowercase address', text.replace(ADDR, ADDR.toLowerCase())],
    ['bad checksum', text.replace(ADDR, ADDR.replace('Fd6', 'fd6'))],
    ['short nonce', text.replace('Nonce: abcdef0123456789', 'Nonce: abc123')],
    ['non-alnum nonce', text.replace('Nonce: abcdef0123456789', 'Nonce: abcdef01-23456789')],
    ['version 2', text.replace('Version: 1', 'Version: 2')],
    ['leading-zero chain', text.replace('Chain ID: 1', 'Chain ID: 01')],
    ['impossible date', text.replace('2026-11-09T12', '2026-02-30T12')],
    ['date without zone', text.replace('12:00:00.000Z', '12:00:00')],
    ['reordered fields', text.replace('Version: 1\nChain ID: 1', 'Chain ID: 1\nVersion: 1')],
    ['unknown field', `${text}\nFoo: bar`],
    ['userinfo in domain', text.replace('studio.yourwei.store wants', 'evil@studio.yourwei.store wants')],
    ['missing blank line', text.replace(`${ADDR}\n\n`, `${ADDR}\n`)],
    ['statement with a quote', text.replace('Sign in to Yourwei.', 'Sign "in"')],
    ['relative URI', text.replace('URI: https://studio.yourwei.store', 'URI: /login')],
    ['truncated', text.split('\n').slice(0, 6).join('\n')],
  ];
  for (const [name, msg] of bad) {
    test(`rejects ${name}`, () => {
      expect(() => parseSiweMessage(msg)).toThrow(SiweParseError);
    });
  }

  test('builder refuses invalid input', () => {
    expect(() => buildSiweMessage({ ...base, statement: 'line1\nline2' })).toThrow(SiweParseError);
    expect(() => buildSiweMessage({ ...base, chainId: 0 })).toThrow(SiweParseError);
  });

  test('RFC 3339 ranges', () => {
    expect(parseRfc3339('2024-02-29T00:00:00Z')).toBe(Date.UTC(2024, 1, 29));
    expect(() => parseRfc3339('2023-02-29T00:00:00Z')).toThrow();
    expect(() => parseRfc3339('2023-01-01T24:00:00Z')).toThrow();
    expect(parseRfc3339('2023-01-01T01:00:00+01:00')).toBe(Date.UTC(2023, 0, 1));
  });
});
