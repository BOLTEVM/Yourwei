/**
 * Tier 7 chain fixture: finds Foundry, compiles the REAL product contracts plus
 * the test-only mock aggregator into a temp directory, starts anvil on a free
 * port and deploys everything with viem.
 *
 * Nothing is written into packages/boltevm-contracts: forge's out/ and cache/
 * are redirected to the temp directory the caller removes.
 */
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Subprocess } from 'bun';
import {
  createPublicClient,
  createWalletClient,
  decodeErrorResult,
  defineChain,
  http,
  parseEther,
  type Abi,
  type Account,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
  type WalletClient,
} from './viem';
import { generatePrivateKey, privateKeyToAccount } from './viem_accounts';

const REPO = resolve(import.meta.dir, '../../..');
const CONTRACTS_PKG = join(REPO, 'packages/boltevm-contracts');
const TIER7 = import.meta.dir;
export const CHAIN_ID = 31337;

// ---------------------------------------------------------------------------
// Toolchain discovery
// ---------------------------------------------------------------------------

function findTool(name: string): string | null {
  const onPath = Bun.which(name);
  if (onPath) return onPath;
  const exe = process.platform === 'win32' ? `${name}.exe` : name;
  for (const dir of [join(homedir(), 'bin'), join(homedir(), '.foundry', 'bin')]) {
    const p = join(dir, exe);
    if (existsSync(p)) return p;
  }
  return null;
}

export interface Toolchain {
  anvil: string;
  forge: string;
}

/** Returns the Foundry binaries, or a reason the tier must be skipped. */
export function detectToolchain(): { ok: true; tools: Toolchain } | { ok: false; reason: string } {
  const anvil = findTool('anvil');
  const forge = findTool('forge');
  if (!anvil || !forge) {
    return { ok: false, reason: `Foundry not installed (${[!anvil && 'anvil', !forge && 'forge'].filter(Boolean).join(', ')} missing)` };
  }
  return { ok: true, tools: { anvil, forge } };
}

// ---------------------------------------------------------------------------
// Compilation
// ---------------------------------------------------------------------------

export interface Artifact {
  abi: Abi;
  bytecode: Hex;
}

function runForge(forge: string, cwd: string, args: string[]): void {
  const r = Bun.spawnSync([forge, 'build', ...args, '--no-cache'], { cwd, stdout: 'pipe', stderr: 'pipe', env: { ...process.env, FOUNDRY_DISABLE_NIGHTLY_WARNING: '1' } });
  if (r.exitCode !== 0) {
    throw new Error(`forge build failed in ${cwd}:\n${r.stdout.toString()}\n${r.stderr.toString()}`);
  }
}

function readArtifact(outDir: string, file: string, contract: string): Artifact {
  const j = JSON.parse(readFileSync(join(outDir, file, `${contract}.json`), 'utf8')) as { abi: Abi; bytecode: { object: Hex } };
  if (!j.bytecode?.object || j.bytecode.object === '0x') throw new Error(`${contract} has no bytecode`);
  return { abi: j.abi, bytecode: j.bytecode.object };
}

export interface CompiledContracts {
  escrow: Artifact;
  registry: Artifact;
  aggregator: Artifact;
}

/**
 * Product contracts: compiled with the product's own foundry.toml (solc 0.8.20,
 * optimizer 200) from its own folder. The mock aggregator: compiled from this
 * tier's contracts/ folder with --contracts, never added to the product.
 */
export function compileContracts(forge: string, tmp: string): CompiledContracts {
  const productOut = join(tmp, 'forge-product-out');
  runForge(forge, CONTRACTS_PKG, [
    'contracts/YourweiEscrow.sol',
    'contracts/YourweiStoreRegistry.sol',
    '--out', productOut,
    '--cache-path', join(tmp, 'forge-product-cache'),
  ]);
  const mockOut = join(tmp, 'forge-mock-out');
  runForge(forge, TIER7, [
    'contracts/MockAggregatorV3.sol',
    '--root', TIER7,
    '--contracts', 'contracts',
    '--out', mockOut,
    '--cache-path', join(tmp, 'forge-mock-cache'),
    '--use', '0.8.20',
  ]);
  return {
    escrow: readArtifact(productOut, 'YourweiEscrow.sol', 'YourweiEscrow'),
    registry: readArtifact(productOut, 'YourweiStoreRegistry.sol', 'YourweiStoreRegistry'),
    aggregator: readArtifact(mockOut, 'MockAggregatorV3.sol', 'MockAggregatorV3'),
  };
}

// ---------------------------------------------------------------------------
// anvil
// ---------------------------------------------------------------------------

function freePort(): number {
  const s = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('') });
  const port = s.port;
  s.stop(true);
  return port!;
}

export interface Anvil {
  rpcUrl: string;
  proc: Subprocess;
  stop(): Promise<void>;
}

export async function startAnvil(anvilPath: string): Promise<Anvil> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const port = freePort();
    const proc = Bun.spawn([anvilPath, '--port', String(port), '--host', '127.0.0.1', '--chain-id', String(CHAIN_ID), '--silent'], {
      stdout: 'ignore',
      stderr: 'ignore',
    });
    const rpcUrl = `http://127.0.0.1:${port}`;
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline && proc.exitCode === null) {
      try {
        const r = await fetch(rpcUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }),
        });
        const j = (await r.json()) as { result?: string };
        if (j.result && Number(j.result) === CHAIN_ID) {
          return {
            rpcUrl,
            proc,
            stop: async () => {
              proc.kill();
              await proc.exited;
            },
          };
        }
      } catch {
        /* not up yet */
      }
      await Bun.sleep(100);
    }
    proc.kill();
    await proc.exited;
  }
  throw new Error('anvil did not start');
}

// ---------------------------------------------------------------------------
// Clients and accounts
// ---------------------------------------------------------------------------

export function anvilChain(rpcUrl: string): Chain {
  return defineChain({
    id: CHAIN_ID,
    name: 'anvil',
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: { default: { http: [rpcUrl] } },
  });
}

/** A funded test account: viem local account + wallet client. */
export type Who = { account: Account; address: Address; wallet: WalletClient };

export interface ChainCtx {
  rpcUrl: string;
  chain: Chain;
  pub: PublicClient;
  rpc<T = unknown>(method: string, params: unknown[]): Promise<T>;
  /** A fresh random account funded with 100 ETH via anvil_setBalance (no well-known keys). */
  newAccount(eth?: string): Promise<Who>;
  balance(a: Address): Promise<bigint>;
  deploy(artifact: Artifact, from: WalletClient, args?: readonly unknown[]): Promise<Address>;
  /** Sends a tx and waits for its receipt; throws if it reverted. */
  send(from: WalletClient, tx: { to: Address; data: Hex; value?: bigint; gas?: bigint }): Promise<{ hash: Hex; status: 'success' | 'reverted'; gasCost: bigint }>;
}

export function chainCtx(rpcUrl: string): ChainCtx {
  const chain = anvilChain(rpcUrl);
  // anvil automines: poll receipts every 25 ms instead of viem's 4 s default.
  const pub = createPublicClient({ chain, transport: http(rpcUrl), cacheTime: 0, pollingInterval: 25 }) as PublicClient;
  let rpcId = 0;
  const rpc = async <T>(method: string, params: unknown[]): Promise<T> => {
    const r = await fetch(rpcUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }),
    });
    const j = (await r.json()) as { result?: T; error?: { message: string } };
    if (j.error) throw new Error(`${method}: ${j.error.message}`);
    return j.result as T;
  };
  const ctx: ChainCtx = {
    rpcUrl,
    chain,
    pub,
    rpc,
    async newAccount(eth = '100') {
      const account = privateKeyToAccount(generatePrivateKey());
      await rpc('anvil_setBalance', [account.address, `0x${parseEther(eth).toString(16)}`]);
      const wallet = createWalletClient({ account, chain, transport: http(rpcUrl), pollingInterval: 25 }) as WalletClient;
      return { account, address: account.address, wallet };
    },
    balance: (a) => pub.getBalance({ address: a }),
    async deploy(artifact, from, args = []) {
      const hash = await from.deployContract({ abi: artifact.abi, bytecode: artifact.bytecode, args, account: from.account!, chain });
      const r = await pub.waitForTransactionReceipt({ hash });
      if (r.status !== 'success' || !r.contractAddress) throw new Error('deploy failed');
      return r.contractAddress;
    },
    async send(from, tx) {
      const hash = await from.sendTransaction({ account: from.account!, chain, to: tx.to, data: tx.data, value: tx.value ?? 0n, ...(tx.gas ? { gas: tx.gas } : {}) });
      const r = await pub.waitForTransactionReceipt({ hash });
      return { hash, status: r.status, gasCost: r.gasUsed * r.effectiveGasPrice };
    },
  };
  return ctx;
}

/**
 * Runs an eth_call and returns the custom error name it reverts with, or null
 * when it succeeds. Decoded against the forge artifact ABI (the full error set).
 */
export async function revertName(pub: PublicClient, abi: Abi, call: { account: Address; to: Address; data: Hex; value?: bigint }): Promise<string | null> {
  try {
    await pub.call({ account: call.account, to: call.to, data: call.data, value: call.value });
    return null;
  } catch (e) {
    let cur: unknown = e;
    for (let depth = 0; cur && depth < 10; depth++) {
      const d = (cur as { data?: unknown }).data;
      const hex = typeof d === 'string' ? d : typeof (d as { data?: unknown } | undefined)?.data === 'string' ? (d as { data: string }).data : null;
      if (hex && hex.startsWith('0x') && hex.length >= 10) {
        try {
          return decodeErrorResult({ abi, data: hex as Hex }).errorName;
        } catch {
          return `undecoded:${hex.slice(0, 10)}`;
        }
      }
      cur = (cur as { cause?: unknown }).cause;
    }
    return `reverted:${e instanceof Error ? e.message.split('\n')[0] : 'unknown'}`;
  }
}
