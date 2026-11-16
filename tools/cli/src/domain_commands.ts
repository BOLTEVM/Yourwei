import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  edgeConfigFromEnv,
  DomainService,
  InMemoryDomainStore,
  type DnsLookup,
  type DomainConfig,
  type EdgeConfig,
  type Registrar,
  registrarGuide,
} from '@yourwei/domain-manager';

interface Result { code: number; message: string; command: string; args: string[] }

const REGISTRARS: Registrar[] = ['cloudflare', 'godaddy', 'namecheap', 'squarespace', 'porkbun', 'route53'];

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
}

/** Loads the JSON state file into an in-memory store; saves atomically after changes. */
function loadStore(file: string): InMemoryDomainStore {
  const store = new InMemoryDomainStore();
  if (existsSync(file)) {
    const rows = JSON.parse(readFileSync(file, 'utf8')) as DomainConfig[];
    for (const r of rows) store.put(r);
  }
  return store;
}

function saveStore(file: string, store: InMemoryDomainStore): void {
  const rows = store.all();
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(rows, null, 2), { mode: 0o600 });
  renameSync(tmp, file);
}

export async function runDomainCommand(
  args: string[],
  env: Record<string, string | undefined>,
  resolvers?: DnsLookup[]
): Promise<Result> {
  const [sub, domain] = args;
  const fail = (message: string): Result => ({ code: 1, message, command: 'domain', args });

  if ((sub !== 'add' && sub !== 'verify') || !domain) {
    return fail('Usage: yourwei domain <add|verify> <domain> [--store <id>] [--merchant <0x..>] [--registrar <name>]');
  }
  let edge: EdgeConfig;
  try {
    edge = edgeConfigFromEnv(env);
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e));
  }

  const stateFile = join(env.YOURWEI_STATE_DIR ?? '.yourwei', 'domains.json');
  const store = loadStore(stateFile);
  const svc = new DomainService({ edge, store, resolvers });

  try {
    if (sub === 'add') {
      const storeId = flag(args, 'store');
      const merchant = flag(args, 'merchant');
      if (!storeId || !merchant) return fail('domain add requires --store <id> and --merchant <0x address>');
      const { config, instructions } = await svc.addDomain({ domain, storeId, merchantAddress: merchant });
      saveStore(stateFile, store);
      const reg = flag(args, 'registrar') as Registrar | undefined;
      if (reg && !REGISTRARS.includes(reg)) return fail(`Unknown registrar. Choose one of: ${REGISTRARS.join(', ')}`);
      const body = reg
        ? registrarGuide(reg, instructions)
        : instructions.map((r) => `${r.type.padEnd(5)} ${r.registrarHost.padEnd(28)} ${r.value}`).join('\n');
      return {
        code: 0,
        command: 'domain',
        args,
        message: `Domain ${config.domain} added (status: ${config.status}). Create these DNS records, then run: yourwei domain verify ${config.domain}\n\n${body}`,
      };
    }

    const known = (store.get(domain.toLowerCase()) as DomainConfig | undefined);
    if (!known) return fail(`Domain ${domain} is not registered here. Run: yourwei domain add ${domain} --store <id> --merchant <0x..>`);
    const { config, result } = await svc.verifyDomain(domain);
    saveStore(stateFile, store);
    const lines = result.records.map((r) => `  [${r.state.toUpperCase().padEnd(10)}] ${r.type} ${r.host} -> ${r.value}`);
    return {
      code: result.verified ? 0 : 2,
      command: 'domain',
      args,
      message: [`${config.domain}: ${config.status}`, ...lines, ...result.diagnostics.map((d) => `  ! ${d}`)].join('\n'),
    };
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e));
  }
}
