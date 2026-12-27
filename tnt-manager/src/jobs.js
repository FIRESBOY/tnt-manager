import fs from 'node:fs';
import path from 'node:path';
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
  PermissionFlagsBits,
} from 'discord.js';
import { config } from './config.js';
import { describePlan, validatePlan } from './plan.js';
import { applyActions, isRiskyAction } from './apply.js';
import { isTextChannel, memberHasRole, resolveChannel } from './utils.js';
import { COLORS, RULE, iconFor, note as smallNote, pill, quote, tntEmbed, tntNotice, tntPayload } from './theme.js';

/**
 * Chat jobs: Buffy writes a job file into jobs/inbox/. The bot reads it,
 * runs the actions in Discord, and writes the result to jobs/done/<id>.json.
 */
const activeJobs = new Map();
let polling = false;

function inboxDir() {
  return path.join(config.jobsDir, 'inbox');
}

function doneDir() {
  return path.join(config.jobsDir, 'done');
}

function serialize(job) {
  const guilds = {};
  for (const [guildId, state] of job.guilds) {
    guilds[guildId] = { name: state.name, status: state.status, results: state.results };
  }
  return {
    id: job.id,
    prompt: job.prompt,
    summary: job.summary,
    status: job.status,
    error: job.error ?? null,
    createdAt: job.createdAt,
    updatedAt: new Date().toISOString(),
    completedAt: job.completedAt ?? null,
    guilds,
  };
}

function writeResult(job) {
  fs.mkdirSync(doneDir(), { recursive: true });
  const file = path.join(doneDir(), `${job.id}.json`);
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(serialize(job), null, 2));
  fs.renameSync(tmp, file);
}

function canPost(channel, me) {
  if (!isTextChannel(channel)) return false;
  const perms = channel.permissionsFor(me);
  return Boolean(
    perms?.has([
      PermissionFlagsBits.ViewChannel,
      PermissionFlagsBits.SendMessages,
      PermissionFlagsBits.EmbedLinks,
    ]),
  );
}

function findConfirmChannel(guild, notifyRef) {
  const me = guild.members.me;
  if (!me) return null;
  if (notifyRef) {
    const channel = resolveChannel(guild, notifyRef, null);
    if (channel && canPost(channel, me)) return channel;
  }
  const preferred = ['bot-commands', 'bot', 'staff', 'commands', 'general', 'main', 'chat'];
  for (const name of preferred) {
    const channel = guild.channels.cache.find(
      (item) => canPost(item, me) && item.name.toLowerCase() === name,
    );
    if (channel) return channel;
  }
  if (guild.systemChannel && canPost(guild.systemChannel, me)) return guild.systemChannel;
  return guild.channels.cache.find((item) => canPost(item, me)) ?? null;
}

function finalize(job) {
  const states = [...job.guilds.values()].map((state) => state.status);
  if (states.some((status) => status === 'pending' || status === 'awaiting_confirmation')) {
    job.status = states.includes('awaiting_confirmation') ? 'awaiting_confirmation' : 'running';
    return;
  }
  if (states.every((status) => status === 'done')) job.status = 'done';
  else if (states.every((status) => status === 'cancelled')) job.status = 'cancelled';
  else job.status = 'partial';
  job.completedAt = new Date().toISOString();
  activeJobs.delete(job.id);
}

async function processGuild(client, store, job, guild, raw) {
  const state = job.guilds.get(guild.id);
  const needsConfirm = job.plan.actions.some(isRiskyAction);

  if (!needsConfirm) {
    const results = await applyActions({
      guild,
      currentChannel: null,
      member: null,
      plan: job.plan,
      store,
      client,
    });
    state.results = results;
    state.status = results.some((line) => line.startsWith('⚠️')) ? 'warnings' : 'done';
    return;
  }

  const channel = findConfirmChannel(guild, raw.notifyChannel);
  if (!channel) {
    state.status = 'failed';
    state.results = ['⚠️ I could not find a channel where I can send the Confirm message.'];
    return;
  }

  const lines = describePlan(job.plan)
    .map((line, index) => `${index + 1}. ${line}`)
    .join('\n');
  const embed = tntEmbed({
    color: COLORS.orange,
    key: `job ${job.id}`,
  })
    .setDescription(
      [
        `${pill('confirm')}  **Confirm This Action**`,
        '',
        job.summary ? quote(job.summary) : '',
        RULE,
        '**✦ What will change**',
        lines,
        '',
        smallNote(`Confirm runs this in ${guild.name}. Cancel changes nothing. This message works while the bot is online.`),
      ]
        .filter(Boolean)
        .join('\n')
        .slice(0, 4096),
    );
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`job:confirm:${job.id}:${guild.id}`)
      .setLabel('Confirm')
      .setEmoji('✅')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`job:cancel:${job.id}:${guild.id}`)
      .setLabel('Cancel')
      .setEmoji('✖️')
      .setStyle(ButtonStyle.Secondary),
  );

  const message = await channel.send(
    tntPayload(embed, {
      components: [row],
      allowedMentions: { parse: [] },
    }),
  );
  state.status = 'awaiting_confirmation';
  state.results = [`⏳ Waiting for Confirm in <#${channel.id}> (${message.url}).`];
}

async function runJob(client, store, raw) {
  const rawId = String(raw.id ?? '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40);
  const id = rawId || `j_${Date.now().toString(36)}`;
  const job = {
    id,
    prompt: String(raw.prompt ?? '').slice(0, 4000),
    summary: String(raw.summary ?? '').slice(0, 1500),
    createdAt: new Date().toISOString(),
    plan: { reply: String(raw.summary ?? ''), actions: [] },
    guilds: new Map(),
    status: 'running',
  };

  const { plan, error } = validatePlan({ reply: job.summary, actions: raw.actions });
  if (error) {
    job.status = 'error';
    job.error = error;
    job.completedAt = new Date().toISOString();
    writeResult(job);
    console.error(`Job ${id} has an invalid plan: ${error}`);
    return;
  }
  job.plan = plan;

  let guilds;
  if (raw.guild) {
    const ref = String(raw.guild).trim().toLowerCase();
    guilds = [...client.guilds.cache.values()].filter(
      (guild) => guild.id === ref || guild.name.toLowerCase() === ref,
    );
  } else {
    guilds = [...client.guilds.cache.values()];
  }
  if (guilds.length === 0) {
    job.status = 'error';
    job.error = raw.guild
      ? `The bot is not in a server named "${raw.guild}".`
      : 'The bot is not in any server yet.';
    job.completedAt = new Date().toISOString();
    writeResult(job);
    return;
  }

  for (const guild of guilds) {
    job.guilds.set(guild.id, { name: guild.name, status: 'pending', results: [] });
  }
  activeJobs.set(id, job);
  writeResult(job);

  for (const guild of guilds) {
    try {
      await processGuild(client, store, job, guild, raw);
    } catch (error) {
      console.error(`Job ${id} failed in ${guild.name}:`, error);
      const state = job.guilds.get(guild.id);
      state.status = 'failed';
      state.results.push(`⚠️ ${error.message}`);
    }
    writeResult(job);
  }
  finalize(job);
  writeResult(job);
}

async function pollInbox(client, store) {
  if (!client.isReady()) return;
  let files = [];
  try {
    files = fs
      .readdirSync(inboxDir())
      .filter((name) => name.endsWith('.json'))
      .sort();
  } catch {
    return;
  }
  for (const file of files) {
    const full = path.join(inboxDir(), file);
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(full, 'utf8'));
      fs.unlinkSync(full);
    } catch (error) {
      try {
        fs.unlinkSync(full);
      } catch {
        // File is already gone.
      }
      const job = {
        id: file.replace(/\.json$/i, '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) || `j_${Date.now().toString(36)}`,
        prompt: '',
        summary: '',
        createdAt: new Date().toISOString(),
        plan: { reply: '', actions: [] },
        guilds: new Map(),
        status: 'error',
        error: `The job file is not valid JSON: ${error.message}`,
        completedAt: new Date().toISOString(),
      };
      writeResult(job);
      continue;
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      const job = {
        id: file.replace(/\.json$/i, '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) || `j_${Date.now().toString(36)}`,
        prompt: '',
        summary: '',
        createdAt: new Date().toISOString(),
        plan: { reply: '', actions: [] },
        guilds: new Map(),
        status: 'error',
        error: 'The job file must contain a JSON object.',
        completedAt: new Date().toISOString(),
      };
      writeResult(job);
      continue;
    }
    try {
      await runJob(client, store, raw);
    } catch (error) {
      console.error(`Job ${file} failed:`, error);
    }
  }
}

export function startJobRunner(client, store) {
  fs.mkdirSync(inboxDir(), { recursive: true });
  fs.mkdirSync(doneDir(), { recursive: true });
  fs.mkdirSync(path.resolve(process.cwd(), 'assets'), { recursive: true });

  const tick = () => {
    if (polling) return;
    polling = true;
    pollInbox(client, store)
      .catch((error) => console.error('Job poll failed:', error))
      .finally(() => {
        polling = false;
      });
  };
  setInterval(tick, config.jobPollMs);
  tick();
}

/** Handles the Confirm and Cancel buttons of a chat job. */
export async function handleJobButton(interaction, verb, rest, store, client) {
  const [jobId, guildId] = rest;
  const job = activeJobs.get(jobId);
  const state = job?.guilds.get(guildId);
  if (!job || !state || state.status !== 'awaiting_confirmation') {
    await interaction.reply({
      content: 'This confirmation is no longer active.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const allowed =
    !config.requireManager ||
    Boolean(interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) ||
    config.adminRoleIds.some((roleId) => memberHasRole(interaction.member, roleId));
  if (!allowed) {
    await interaction.reply({
      content: 'Only a member with the "Manage Server" permission can confirm this action.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (verb === 'cancel') {
    state.status = 'cancelled';
    state.results = ['❌ Cancelled. Nothing changed in this server.'];
    finalize(job);
    writeResult(job);
    await interaction.update(tntNotice('❌ Cancelled. Nothing changed in this server.'));
    return;
  }
  if (verb !== 'confirm') {
    await interaction.reply({ content: 'Unknown job action.', flags: MessageFlags.Ephemeral });
    return;
  }

  await interaction.deferUpdate();
  const guild =
    client.guilds.cache.get(guildId) ?? (await client.guilds.fetch(guildId).catch(() => null));
  let results;
  if (!guild) {
    results = ['⚠️ The bot is no longer in this server.'];
  } else {
    results = await applyActions({
      guild,
      currentChannel: null,
      member: interaction.member,
      plan: job.plan,
      store,
      client,
    });
  }
  state.results = results;
  state.status = results.some((line) => line.startsWith('⚠️')) ? 'warnings' : 'done';
  finalize(job);
  writeResult(job);

  const hasWarning = results.some((line) => line.startsWith('⚠️'));
  const embed = tntEmbed({
    color: hasWarning ? COLORS.orange : COLORS.green,
    key: `job ${job.id}`,
  })
    .setDescription(
      [
        `${pill(hasWarning ? 'warnings' : 'done')}  **${hasWarning ? 'Applied With Warnings' : 'Applied'}**`,
        '',
        job.summary ? quote(job.summary) : '',
        RULE,
        '**✦ Results**',
        results.map((line, index) => `**${String(index + 1).padStart(2, '0')}** · ${line}`).join('\n'),
      ]
        .filter(Boolean)
        .join('\n')
        .slice(0, 4096),
    );
  await interaction.editReply(tntPayload(embed, { allowedMentions: { parse: [] } }));
}
