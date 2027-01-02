#!/usr/bin/env node
/**
 * Fail CI when a real looking secret is committed.
 *
 * Checks:
 * 1. No committed .env file other than .env.example or .env.public templates.
 * 2. Sensitive variables in env templates are empty or obvious placeholders,
 *    and no variable is documented twice in one template.
 * 3. Source and docs contain no well known credential shapes and no literal
 *    assignment to a secret sounding name.
 *
 * Run `node scripts/check-no-secrets.mjs --self-test` to verify the checker
 * itself against synthetic fixtures. Findings never print the matched value.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, extname, join, relative } from 'node:path';

const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', '.next', 'coverage', '.turbo']);
const SKIP_FILES = new Set(['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml']);
const BINARY_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.pdf', '.zip', '.gz', '.woff', '.woff2', '.ttf', '.mp4', '.mp3', '.wasm']);
const ENV_TEMPLATE = /^\.env\.(example|public|sample)$/;
const SENSITIVE_NAME = /(PRIVATE_KEY|SECRET|PASSWORD|PASSWD|MNEMONIC|SEED_PHRASE|API_KEY|ACCESS_TOKEN|AUTH_TOKEN|BOT_TOKEN|SERVICE_ACCOUNT)/;
const PUBLIC_PREFIX = /^(NEXT_PUBLIC_|EXPO_PUBLIC_)/;

const PLACEHOLDER = /^(|your[-_ ].*|.*[-_ ](example|placeholder|changeme|dummy|fake|mock|test).*|example.*|placeholder.*|changeme.*|dummy.*|fake.*|mock.*|test[-_ ].*|x{3,}.*|<[^>]*>|\$\{[^}]*\}|process\.env\..*|undefined|null|none|redacted|\*{3,})$/i;

function isPlaceholder(value) {
  const cleaned = value.trim().replace(/^['"]|['"]$/g, '');
  return PLACEHOLDER.test(cleaned);
}

function isSensitiveEnvName(name) {
  if (!SENSITIVE_NAME.test(name)) return false;
  // Public prefixed variables are shipped to browsers by design. They still
  // must never carry a private key, secret, password, or token.
  if (PUBLIC_PREFIX.test(name) && !/(PRIVATE|SECRET|PASSWORD|TOKEN|MNEMONIC)/.test(name)) {
    return false;
  }
  return true;
}

// Patterns are assembled so this file does not itself contain a credential shape.
const CREDENTIAL_PATTERNS = [
  ['private key block', new RegExp('-{5}BEGIN (?:RSA |EC |OPENSSH |PGP )?PRIVATE' + ' KEY-{5}')],
  ['AWS access key', /\bAKIA[0-9A-Z]{16}\b/],
  ['GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/],
  ['OpenAI style key', /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/],
  ['Groq key', /\bgsk_[A-Za-z0-9]{20,}\b/],
  ['Slack token', /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{20,}\b/],
  ['Telegram bot token', /\b\d{8,10}:AA[A-Za-z0-9_-]{30,}\b/],
];

const LITERAL_ASSIGNMENT =
  /\b([A-Za-z0-9_]*(?:PRIVATE_KEY|SECRET|PASSWORD|MNEMONIC|SEED_PHRASE|API_KEY|ACCESS_TOKEN|AUTH_TOKEN|BOT_TOKEN)[A-Za-z0-9_]*)\s*[:=]\s*['"]([^'"]{8,})['"]/g;

function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) yield* walk(join(dir, entry.name));
    } else if (entry.isFile()) {
      yield join(dir, entry.name);
    }
  }
}

function checkEnvTemplate(file, text, findings) {
  const seen = new Map();
  text.split(/\r?\n/).forEach((line, index) => {
    const match = line.match(/^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)=(.*)$/);
    if (!match) return;
    const [, name, rawValue] = match;
    if (seen.has(name)) {
      findings.push(`${file}:${index + 1} duplicates ${name} first documented on line ${seen.get(name)}`);
    } else {
      seen.set(name, index + 1);
    }
    if (isSensitiveEnvName(name) && !isPlaceholder(rawValue)) {
      findings.push(`${file}:${index + 1} sets sensitive variable ${name} to a non placeholder value`);
    }
  });
}

export function scan(root) {
  const findings = [];
  for (const path of walk(root)) {
    const file = relative(root, path);
    const name = basename(path);
    if (SKIP_FILES.has(name) || BINARY_EXT.has(extname(name).toLowerCase())) continue;
    if (statSync(path).size > 2_000_000) continue;

    if (name.startsWith('.env') && !ENV_TEMPLATE.test(name)) {
      findings.push(`${file} is a committed env file, only .env.example and .env.public templates may be committed`);
      continue;
    }

    const text = readFileSync(path, 'utf8');
    if (text.includes('\0')) continue;

    if (ENV_TEMPLATE.test(name)) checkEnvTemplate(file, text, findings);

    text.split(/\r?\n/).forEach((line, index) => {
      for (const [label, pattern] of CREDENTIAL_PATTERNS) {
        if (pattern.test(line) && !isPlaceholder(line)) {
          findings.push(`${file}:${index + 1} contains a ${label} shape`);
        }
      }
      for (const match of line.matchAll(LITERAL_ASSIGNMENT)) {
        const sensitiveSuffix = /(^|_)(PRIVATE_KEY|SECRET|PASSWORD|MNEMONIC|SEED_PHRASE|API_KEY|ACCESS_TOKEN|AUTH_TOKEN|BOT_TOKEN)$/.test(match[1]);
        if (sensitiveSuffix && !isPlaceholder(match[2])) {
          findings.push(`${file}:${index + 1} assigns a literal value to ${match[1]}`);
        }
      }
    });
  }
  return findings;
}

function selfTest() {
  const dir = mkdtempSync(join(tmpdir(), 'swapsmith-secret-check-'));
  try {
    mkdirSync(join(dir, 'src'));
    writeFileSync(join(dir, '.env.example'), 'GROQ_API_KEY=\nNEXT_PUBLIC_APP_URL=http://localhost:3000\n');
    writeFileSync(join(dir, 'src', 'ok.ts'), "export const key = process.env.GROQ_API_KEY;\nconst label = 'your-api-key-here';\n");
    const clean = scan(dir);
    if (clean.length !== 0) throw new Error(`clean fixture flagged: ${clean.join('; ')}`);

    writeFileSync(join(dir, '.env.example'), 'GROQ_API_KEY=realvalue123456\nGROQ_API_KEY=\n');
    writeFileSync(join(dir, '.env'), 'BOT_TOKEN=realvalue123456\n');
    writeFileSync(join(dir, 'src', 'bad.ts'), `export const token = 'ghp_${'a'.repeat(30)}';\n`);
    const dirty = scan(dir);
    const expected = ['non placeholder', 'duplicates', 'committed env file', 'GitHub token'];
    for (const needle of expected) {
      if (!dirty.some((finding) => finding.includes(needle))) {
        throw new Error(`dirty fixture missed "${needle}": ${dirty.join('; ')}`);
      }
    }
    if (dirty.some((finding) => finding.includes('realvalue123456'))) {
      throw new Error('findings must never print the secret value');
    }
    console.log('check-no-secrets self-test passed');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const arg = process.argv[2];
if (arg === '--self-test') {
  selfTest();
} else {
  const root = arg ?? process.cwd();
  const findings = scan(root);
  if (findings.length > 0) {
    console.error('Secret check failed:');
    for (const finding of findings) console.error(`  ${finding}`);
    console.error('Remove the value, rotate it if it was real, and document only the variable name in an env template.');
    process.exit(1);
  }
  console.log('Secret check passed: no committed env files, env templates hold no sensitive values, no credential shapes found.');
}
