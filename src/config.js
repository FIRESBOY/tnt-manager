import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'dotenv';

// Project root: the folder that holds package.json and .env.
const rootDir = fileURLToPath(new URL('..', import.meta.url));

function cleanValue(value) {
  let text = String(value ?? '').replace(/^\uFEFF/, '').trim();
  if (
    (text.startsWith('"') && text.endsWith('"')) ||
    (text.startsWith("'") && text.endsWith("'"))
  ) {
    text = text.slice(1, -1).trim();
  }
  return text;
}

// Lenient fallback for hand-edited lines: KEY = value, export KEY=value, "KEY"=value, trailing # comment.
function lenientParse(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^\s*(?:export\s+)?["']?([A-Za-z_][A-Za-z0-9_]*)["']?\s*=\s*(.*)$/);
    if (!match) continue;
    let value = match[2].trim();
    if (!/^["']/.test(value)) value = value.replace(/\s+#.*$/, '').trim();
    out[match[1]] = cleanValue(value);
  }
  return out;
}

function readEnvFile(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  const clean = text.replace(/^\uFEFF/, '');
  let parsed = {};
  try {
    parsed = parse(clean);
  } catch {
    parsed = {};
  }
  const lenient = lenientParse(clean);
  const out = {};
  for (const key of new Set([...Object.keys(parsed), ...Object.keys(lenient)])) {
    const fromParsed = cleanValue(parsed[key]);
    const fromLenient = cleanValue(lenient[key]);
    out[key] = fromParsed || fromLenient;
  }
  return out;
}

const envFiles = [...new Set([path.join(rootDir, '.env'), path.join(process.cwd(), '.env')])];
const fileEnv = {};
const checkedFiles = [];
for (const file of envFiles) {
  const parsed = readEnvFile(file);
  checkedFiles.push({
    file,
    exists: parsed !== null,
    keys: parsed ? Object.keys(parsed).filter((key) => parsed[key] !== '') : [],
  });
  if (!parsed) continue;
  for (const [key, value] of Object.entries(parsed)) {
    if (value !== '' && fileEnv[key] === undefined) fileEnv[key] = value;
  }
}

// A real value wins: non-empty environment variable first, then non-empty .env value.
function readEnv(name) {
  return cleanValue(process.env[name]) || fileEnv[name] || '';
}

function list(value) {
  return (value || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

export const config = {
  token: readEnv('DISCORD_TOKEN'),
  clientId: readEnv('DISCORD_CLIENT_ID'),
  guildId: readEnv('GUILD_ID'),
  prefix: readEnv('PREFIX') || '!ai',
  messageContentIntent: readEnv('MESSAGE_CONTENT_INTENT') === 'true',
  allowedChannelIds: list(readEnv('ALLOWED_CHANNEL_IDS')),
  adminRoleIds: list(readEnv('ADMIN_ROLE_IDS')),
  requireManager: readEnv('REQUIRE_MANAGE_SERVER') !== 'false',
  aiApiKey: readEnv('AI_API_KEY'),
  aiBaseUrl: (readEnv('AI_BASE_URL') || 'https://api.openai.com/v1').replace(/\/+$/, ''),
  aiModel: readEnv('AI_MODEL') || 'gpt-4o-mini',
  dataFile: readEnv('DATA_FILE') || 'data/state.json',
  jobsDir: readEnv('JOBS_DIR') || 'jobs',
  jobPollMs: Number(readEnv('JOB_POLL_MS')) > 0 ? Number(readEnv('JOB_POLL_MS')) : 2000,
  planTtlMs: 10 * 60 * 1000,
  // Web dashboard. It runs inside the bot process.
  webEnabled: readEnv('WEB_ENABLED') !== 'false',
  webPort: Number(readEnv('WEB_PORT') || readEnv('SERVER_PORT') || readEnv('PORT')) || 3000,
  dashboardPassword: readEnv('DASHBOARD_PASSWORD'),
};

if (!config.token) {
  console.error('Missing DISCORD_TOKEN. Token check:');
  console.error(`- Process environment DISCORD_TOKEN: ${
    process.env.DISCORD_TOKEN === undefined
      ? 'not set'
      : cleanValue(process.env.DISCORD_TOKEN) === ''
        ? 'set but empty'
        : 'set'
  }`);
  for (const item of checkedFiles) {
    console.error(
      item.exists
        ? `- ${item.file}: exists, keys with a value: ${item.keys.join(', ') || '(none)'}`
        : `- ${item.file}: file not found`,
    );
  }
}
