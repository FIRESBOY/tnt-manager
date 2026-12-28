import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, MessageFlags, ModalBuilder, PermissionFlagsBits, StringSelectMenuBuilder, TextInputBuilder, TextInputStyle } from 'discord.js';
import { memberHasRole } from './utils.js';
import { COLORS, card, short, tntEmbed, tntNotice, tntPayload } from './theme.js';

const STAFF_ROLES = [
  'TNT・Founder', 'TNT・Leader', 'TNT・Co-Leader', 'TNT・Administrator',
  'TNT・Manager', 'TNT・Moderator', 'TNT・Recruiter', 'TNT・Tester', 'TNT・Staff',
];

function roleByName(guild, name) {
  return guild.roles.cache.find((role) => role.name === name) ?? null;
}

function isStaffMember(interaction) {
  if (interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) return true;
  const guild = interaction.guild;
  if (!guild) return false;
  return STAFF_ROLES.some((name) => {
    const role = roleByName(guild, name);
    return role && memberHasRole(interaction.member, role.id);
  });
}

function findTextChannel(guild, part) {
  return (
    guild.channels.cache.find(
      (channel) =>
        (channel.type === ChannelType.GuildText || channel.type === ChannelType.GuildAnnouncement) &&
        channel.name.includes(part) &&
        !channel.name.startsWith('app-'),
    ) ?? null
  );
}

function parseDuration(text) {
  const match = String(text ?? '').trim().toLowerCase().match(/^(\d+)\s*(s|m|h|d)?$/);
  if (!match) return null;
  const count = Number(match[1]);
  const unit = match[2] ?? 'm';
  const ms = count * { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }[unit];
  if (!count || ms < 1000 || ms > 28 * 86_400_000) return null;
  return ms;
}

export function getAutoMod(store) {
  if (!store.data.automod) store.data.automod = {};
  const c = store.data.automod;
  if (c.enabled === undefined) c.enabled = true;
  if (c.deleteLinks === undefined) c.deleteLinks = true;
  if (!c.punishment) c.punishment = 'none';
  if (!c.timeoutMs) c.timeoutMs = 10 * 60 * 1000;
  if (!Array.isArray(c.exemptChannels)) c.exemptChannels = [];
  if (!Array.isArray(c.exemptRoles)) c.exemptRoles = [];
  if (c.mutedRoleId === undefined) c.mutedRoleId = null;
  if (c.staffPingRoleId === undefined) c.staffPingRoleId = null;
  if (!Array.isArray(c.recent)) c.recent = [];
  if (!Array.isArray(c.wordFilter)) c.wordFilter = [];
  if (c.spamEnabled === undefined) c.spamEnabled = true;
  if (!c.spamThreshold) c.spamThreshold = 5;
  if (!c.spamWindowMs) c.spamWindowMs = 10000;
  if (c.raidEnabled === undefined) c.raidEnabled = true;
  if (!c.raidThreshold) c.raidThreshold = 6;
  if (!c.raidWindowMs) c.raidWindowMs = 15000;
  if (!c.spamTracker) c.spamTracker = {};
  if (!c.raidTracker) c.raidTracker = [];
  return c;
}

function staffPingRoleId(guild, cfg) {
  if (cfg.staffPingRoleId) return cfg.staffPingRoleId;
  return roleByName(guild, 'TNT・Staff')?.id ?? null;
}

function mutedRoleId(guild, cfg) {
  if (cfg.mutedRoleId) return cfg.mutedRoleId;
  return roleByName(guild, 'TNT・Muted')?.id ?? null;
}

export async function runAutoMod(message, store) {
  const guild = message.guild;
  const cfg = getAutoMod(store);
  if (!cfg.enabled || !cfg.deleteLinks) return false;
  if (message.author.bot) return false;
  if (!message.member) return false;
  if (message.member.permissions?.has(PermissionFlagsBits.ManageMessages)) return false;

  const channelName = message.channel?.name || '';
  const parentName = message.channel?.parent?.name || '';
  if (/staff/i.test(channelName) || /staff/i.test(parentName)) return false;
  if (cfg.exemptChannels.includes(message.channelId)) return false;
  if (cfg.exemptRoles.some((id) => message.member.roles.cache.has(id))) return false;

  const content = message.content || '';
  // Word filter
  let wordHit = null;
  if (Array.isArray(cfg.wordFilter) && cfg.wordFilter.length) {
    const lower = content.toLowerCase();
    wordHit = cfg.wordFilter.find((w) => w && lower.includes(String(w).toLowerCase()));
  }
  // Spam detection
  let spamHit = false;
  if (cfg.spamEnabled) {
    const now = Date.now();
    const tracker = cfg.spamTracker[message.author.id] || [];
    const recent = tracker.filter((t) => now - t < cfg.spamWindowMs);
    recent.push(now);
    cfg.spamTracker[message.author.id] = recent;
    store.save();
    if (recent.length >= cfg.spamThreshold) spamHit = true;
  }

  if (!wordHit && !spamHit && !cfg.deleteLinks) {
    // if link deletion disabled and no other hit, skip
  }

  const hasLink = cfg.deleteLinks && /https?:\/\/\S+|www\.\S+/i.test(content);
  if (!wordHit && !spamHit && !hasLink) return false;

  let reason = 'posted a link';
  if (wordHit) reason = `used a filtered word (${wordHit})`;
  else if (spamHit) reason = 'spam (too many messages)';

  try { await message.delete(); } catch (e) { console.error('automod delete failed:', e.message); }

  const staffRoleId = staffPingRoleId(guild, cfg);
  const ping = staffRoleId ? `<@&${staffRoleId}>` : '';
  const reportChannel = findTextChannel(guild, 'member-reports');
  const embed = tntEmbed({ key: 'generic', color: COLORS.red })
    .setTitle(`AutoMod — ${reason === 'posted a link' ? 'Link Removed' : reason === 'spam (too many messages)' ? 'Spam Removed' : 'Message Removed'}`)
    .setDescription(`A link was posted and removed.`)
    .addFields(
      card('User', `<@${message.author.id}>  •  \`${message.author.id}\``),
      card('Channel', `<#${message.channelId}>`),
      card('Content', short(message.content, 500)),
      card('Punishment', cfg.punishment === 'none' ? 'None' : cfg.punishment),
    );
  if (reportChannel) {
    try {
      await reportChannel.send(
        tntPayload(embed, {
          content: ping || undefined,
          allowedMentions: { roles: staffRoleId ? [staffRoleId] : [], parse: [] },
        }),
      );
    } catch (e) { console.error('automod report failed:', e.message); }
  }

  // punishment
  try {
    if (cfg.punishment === 'timeout') {
      await message.member.timeout(cfg.timeoutMs, 'AutoMod: posted a link');
    } else if (cfg.punishment === 'kick') {
      await message.member.kick('AutoMod: posted a link');
    } else if (cfg.punishment === 'ban') {
      await message.member.ban({ reason: 'AutoMod: posted a link', deleteMessageSeconds: 0 });
    } else if (cfg.punishment === 'mute') {
      const rid = mutedRoleId(guild, cfg);
      if (rid) await message.member.roles.add(rid, 'AutoMod: posted a link');
    }
  } catch (e) { console.error('automod punish failed:', e.message); }

  cfg.recent.unshift({ userId: message.author.id, channel: message.channelId, punishment: cfg.punishment, at: Date.now() });
  cfg.recent = cfg.recent.slice(0, 50);
  store.save();
  return true;
}

function prettify(v) { return v.charAt(0).toUpperCase() + v.slice(1); }

function statusLine(cfg) {
  return [
    `**Enabled:** ${cfg.enabled ? '✅ On' : '⛔ Off'}`,
    `**Link deletion:** ${cfg.deleteLinks ? '✅ On' : '⛔ Off'}`,
    `**Punishment:** ${cfg.punishment === 'none' ? 'None' : prettify(cfg.punishment)}${cfg.punishment === 'timeout' ? ` (${Math.round(cfg.timeoutMs / 60000)}m)` : ''}`,
  ].join('\n');
}

export function autoModPanelPayload(store, guild, { ephemeral = true } = {}) {
  const cfg = getAutoMod(store);
  const embed = tntEmbed({ key: 'staff-automod', color: COLORS.purple })
    .setTitle('AutoMod Control')
    .setDescription(statusLine(cfg));
  const rows = [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId('staff:automod:toggle')
        .setLabel(cfg.enabled ? 'Disable AutoMod' : 'Enable AutoMod')
        .setStyle(cfg.enabled ? ButtonStyle.Danger : ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId('staff:automod:links')
        .setLabel(cfg.deleteLinks ? 'Disable Link Delete' : 'Enable Link Delete')
        .setStyle(cfg.deleteLinks ? ButtonStyle.Danger : ButtonStyle.Success),
    ),
    new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId('staff:automod:punishpick')
        .setPlaceholder('Set punishment for link posting')
        .addOptions([
          { label: 'No punishment', value: 'none' },
          { label: 'Timeout 10m', value: 'timeout:10m' },
          { label: 'Timeout 1h', value: 'timeout:1h' },
          { label: 'Timeout 1d', value: 'timeout:1d' },
          { label: 'Kick', value: 'kick' },
          { label: 'Ban', value: 'ban' },
          { label: 'Mute role', value: 'mute' },
        ]),
    ),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId('staff:automod:timeout')
        .setLabel('Set Timeout Duration')
        .setEmoji('⏱️')
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId('staff:automod:words')
        .setLabel('Set Word Filter')
        .setEmoji('🚫')
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId('staff:automod:recent')
        .setLabel('Recent Actions')
        .setEmoji('📋')
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId('tnt:dismiss')
        .setLabel('Dismiss')
        .setEmoji('🗑️')
        .setStyle(ButtonStyle.Secondary),
    ),
  ];
  return tntPayload(embed, { components: rows, flags: ephemeral ? MessageFlags.Ephemeral : 0, dismiss: false });
}

export function handleAutoModButton(interaction, store, client) {
  console.log('handleAutoModButton entry:', interaction.customId);
  // returns a promise
  return (async () => {
    if (!isStaffMember(interaction)) {
      await interaction.reply(tntNotice('🔒 Only TNT staff can use this panel.', { flags: MessageFlags.Ephemeral }));
      return;
    }
    const guild = interaction.guild;
    const cfg = getAutoMod(store);
    const ephemeral = interaction.message?.flags?.has?.(MessageFlags.Ephemeral) ?? true;
    const parts = interaction.customId.split(':');
    const sub = parts[2];

    if (sub === 'recent') {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const list = cfg.recent.length
        ? cfg.recent.slice(0, 15).map((r) => `• <@${r.userId}> in <#${r.channel}> — ${r.punishment} — <t:${Math.floor(r.at / 1000)}:R>`).join('\n')
        : 'No recent auto-mod actions.';
      const embed = tntEmbed({ key: 'staff cooldowns', color: COLORS.red })
        .setTitle('Recent AutoMod Actions')
        .setDescription(list);
      await interaction.editReply(tntPayload(embed, { allowedMentions: { parse: [] }, dismiss: true }));
      return;
    }

    if (sub === 'toggle') {
      cfg.enabled = !cfg.enabled;
      store.save();
      await interaction.deferUpdate();
      await interaction.editReply(autoModPanelPayload(store, guild, { ephemeral }));
      return;
    }

    if (sub === 'links') {
      cfg.deleteLinks = !cfg.deleteLinks;
      store.save();
      await interaction.deferUpdate();
      await interaction.editReply(autoModPanelPayload(store, guild, { ephemeral }));
      return;
    }

    if (sub === 'timeout') {
      const modal = new ModalBuilder()
        .setCustomId('staff:automod:timeoutmodal')
        .setTitle('Set AutoMod Timeout Duration');
      const input = new TextInputBuilder()
        .setCustomId('duration')
        .setLabel('Duration (e.g. 10m, 1h, 1d)')
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setMaxLength(10);
      modal.addComponents(new ActionRowBuilder().addComponents(input));
      await interaction.showModal(modal);
      return;
    }

    if (sub === 'words') {
      const modal = new ModalBuilder()
        .setCustomId('staff:automod:wordsmodal')
        .setTitle('Set Word Filter');
      const input = new TextInputBuilder()
        .setCustomId('words')
        .setLabel('Bad words, comma separated')
        .setStyle(TextInputStyle.Paragraph)
        .setRequired(true)
        .setMaxLength(500);
      modal.addComponents(new ActionRowBuilder().addComponents(input));
      await interaction.showModal(modal);
      return;
    }

    // default: open panel
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    await interaction.editReply(autoModPanelPayload(store, guild, { ephemeral: true }));
  })();
}

export function handleAutoModSelect(interaction, store, client) {
  return (async () => {
    if (!isStaffMember(interaction)) {
      await interaction.reply(tntNotice('🔒 Only TNT staff can use this panel.', { flags: MessageFlags.Ephemeral }));
      return;
    }
    const cfg = getAutoMod(store);
    const guild = interaction.guild;
    const ephemeral = interaction.message?.flags?.has?.(MessageFlags.Ephemeral) ?? true;
    const value = interaction.values[0];
    if (value === 'none') cfg.punishment = 'none';
    else if (value === 'kick') cfg.punishment = 'kick';
    else if (value === 'ban') cfg.punishment = 'ban';
    else if (value === 'mute') cfg.punishment = 'mute';
    else if (value.startsWith('timeout:')) {
      cfg.punishment = 'timeout';
      const ms = parseDuration(value.split(':')[1]);
      if (ms) cfg.timeoutMs = ms;
    }
    store.save();
    await interaction.deferUpdate();
    await interaction.editReply(autoModPanelPayload(store, guild, { ephemeral }));
  })();
}

export function handleAutoModModal(interaction, store, client) {
  return (async () => {
    if (!isStaffMember(interaction)) {
      await interaction.reply(tntNotice('🔒 Only TNT staff can use this panel.', { flags: MessageFlags.Ephemeral }));
      return;
    }
    const cfg = getAutoMod(store);
    const guild = interaction.guild;
    const parts = interaction.customId.split(':');
    if (parts[2] === 'wordsmodal') {
      const raw = interaction.fields.getTextInputValue('words');
      cfg.wordFilter = raw.split(',').map((w) => w.trim()).filter(Boolean);
      store.save();
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      await interaction.editReply(autoModPanelPayload(store, guild));
      return;
    }
    const raw = interaction.fields.getTextInputValue('duration');
    const ms = parseDuration(raw);
    if (!ms) {
      await interaction.reply(tntNotice('⚠️ Bad duration. Use a number and a unit, like 10m, 1h or 1d.', { flags: MessageFlags.Ephemeral }));
      return;
    }
    cfg.punishment = 'timeout';
    cfg.timeoutMs = ms;
    store.save();
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    await interaction.editReply(autoModPanelPayload(store, guild));
  })();
}
