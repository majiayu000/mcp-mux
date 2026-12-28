// Config loading: one upstream shared by all accounts, per-account overrides, ${VAR} expansion.

export type OAuthConfig = {
  clientId?: string;
  clientSecret?: string;
  scope?: string;
  callbackPort?: number;
  authorizeParams?: Record<string, string>;
};

type UpstreamFields = {
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  url?: string;
  headers?: Record<string, string>;
  oauth?: OAuthConfig;
};

export type StoreConfig = { type: "keychain"; keychain?: string } | { type: "file"; path?: string };

export type RawConfig = {
  name: string;
  upstream?: UpstreamFields;
  accounts: Record<string, UpstreamFields & { description?: string }>;
  store?: StoreConfig;
};

export type StdioAccount = { kind: "stdio"; command: string; args: string[]; env: Record<string, string>; cwd?: string };
export type HttpAccount = { kind: "http"; url: string; headers: Record<string, string>; oauth?: OAuthConfig };
// `description` is shown to the model next to the account name, e.g. the mailbox address or workspace name.
export type Account = (StdioAccount | HttpAccount) & { description?: string };

export type Config = { name: string; accounts: Record<string, Account>; store?: StoreConfig };

const NAME_RE = /^[A-Za-z0-9_-]+$/;

// Resolve ${VAR} so secrets can live in the environment instead of the config file.
export function expand(s: string, env: Record<string, string | undefined> = process.env): string {
  return s.replace(/\$\{(\w+)\}/g, (_, k: string) => {
    const v = env[k];
    if (v === undefined) throw new Error(`config references unset env var ${k}`);
    return v;
  });
}

function expandDeep<T>(v: T, env: Record<string, string | undefined>): T {
  if (typeof v === "string") return expand(v, env) as T;
  if (Array.isArray(v)) return v.map((x) => expandDeep(x, env)) as T;
  if (v && typeof v === "object") {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, expandDeep(x, env)])) as T;
  }
  return v;
}

function validateStringMap(name: string, field: "env" | "headers", base: unknown, over: unknown, effective: Record<string, string> | undefined): void {
  const message = `account "${name}": "${field}" must be an object of strings`;
  // Check the original containers: the merged fields cannot reveal arrays and
  // strings that were spread into numeric keys, or discarded falsy primitives.
  for (const value of [base, over]) {
    if (value != null && (typeof value !== "object" || Array.isArray(value))) throw new Error(message);
  }
  // Validate effective values, so a valid account override can replace a
  // malformed shared value without rejecting that account.
  if (Object.values(effective ?? {}).some((value) => typeof value !== "string")) throw new Error(message);
}

// Account fields override upstream; env/headers/oauth/authorizeParams merge one level deeper.
function merge(base: UpstreamFields, over: UpstreamFields): UpstreamFields {
  const out: UpstreamFields = { ...base, ...over };
  if (base.env || over.env) out.env = { ...base.env, ...over.env };
  if (base.headers || over.headers) out.headers = { ...base.headers, ...over.headers };
  if (base.oauth || over.oauth) {
    out.oauth = { ...base.oauth, ...over.oauth };
    if (base.oauth?.authorizeParams || over.oauth?.authorizeParams) {
      out.oauth.authorizeParams = { ...base.oauth?.authorizeParams, ...over.oauth?.authorizeParams };
    }
  }
  return out;
}

// Iterate values rather than using Array.every, which skips sparse entries.
function isStringArray(value: unknown): value is string[] {
  if (!Array.isArray(value)) return false;
  for (const arg of value) {
    if (typeof arg !== "string") return false;
  }
  return true;
}

function toAccount(name: string, f: UpstreamFields): Account {
  // JSON input is not constrained by the TypeScript config type. Check
  // effective selectors before truthiness can hide booleans or URL coercion.
  for (const field of ["command", "url"] as const) {
    if (f[field] != null && typeof f[field] !== "string") throw new Error(`account "${name}": "${field}" must be a string`);
  }
  if (f.command && f.url) throw new Error(`account "${name}": set either "command" or "url", not both`);
  if (f.command) {
    if (f.oauth) throw new Error(`account "${name}": "oauth" only applies to url upstreams`);
    if (f.args != null && !isStringArray(f.args)) {
      throw new Error(`account "${name}": "args" must be an array of strings`);
    }
    if (f.cwd != null && typeof f.cwd !== "string") throw new Error(`account "${name}": "cwd" must be a string`);
    return { kind: "stdio", command: f.command, args: f.args ?? [], env: f.env ?? {}, cwd: f.cwd };
  }
  if (f.url) {
    new URL(f.url); // throws on malformed URLs
    return { kind: "http", url: f.url, headers: f.headers ?? {}, oauth: f.oauth };
  }
  throw new Error(`account "${name}": needs "command" (stdio) or "url" (http)`);
}

export function parseConfig(raw: RawConfig, env: Record<string, string | undefined> = process.env): Config {
  if (typeof raw?.name !== "string" || !NAME_RE.test(raw.name)) {
    throw new Error(`config "name" must match ${NAME_RE}`);
  }
  if (raw.accounts !== undefined && (raw.accounts === null || typeof raw.accounts !== "object" || Array.isArray(raw.accounts))) {
    throw new Error('config "accounts" must be an object');
  }
  // A malformed shared container is otherwise silently spread into fields,
  // leaving fully configured accounts apparently valid. Null is still omission.
  if (raw.upstream != null && (typeof raw.upstream !== "object" || Array.isArray(raw.upstream))) {
    throw new Error('config "upstream" must be an object');
  }
  const names = Object.keys(raw.accounts ?? {});
  if (names.length === 0) throw new Error("config has no accounts");
  // Define account names as own data properties, including "__proto__".
  const accounts: Record<string, Account> = Object.fromEntries(names.map((n) => {
    if (!NAME_RE.test(n)) throw new Error(`account name "${n}" must match ${NAME_RE}`);
    const entry = raw.accounts[n];
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) throw new Error(`account "${n}" must be an object`);
    const { description, ...fields } = entry;
    if (description !== undefined && typeof description !== "string") throw new Error(`account "${n}": "description" must be a string`);
    const effective = expandDeep(merge(raw.upstream ?? {}, fields), env);
    // The selected transport can depend on expansion of command or URL.
    if (effective.command && !effective.url) validateStringMap(n, "env", raw.upstream?.env, fields.env, effective.env);
    if (effective.url && !effective.command) validateStringMap(n, "headers", raw.upstream?.headers, fields.headers, effective.headers);
    return [n, { ...toAccount(n, effective), ...(description ? { description } : {}) }];
  }));
  return { name: raw.name, accounts, store: raw.store && expandDeep(raw.store, env) };
}

export async function loadConfig(path: string): Promise<Config> {
  const file = Bun.file(path);
  if (!(await file.exists())) throw new Error(`config not found: ${path}`);
  return parseConfig(await file.json());
}
