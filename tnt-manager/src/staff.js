import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  MessageFlags,
  ModalBuilder,
  PermissionFlagsBits,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
  UserSelectMenuBuilder,
} from 'discord.js';
import { memberHasRole } from './utils.js';
import { COLORS, card, short, tntEmbed, tntNotice, tntPayload } from './theme.js';
import { handleAutoModButton, handleAutoModSelect, handleAutoModModal, autoModPanelPayload } from './automod.js';

/**
 * Staff panel: quick staff actions from one place.
 * - Remove a player's reapply cooldown.
 * - Remove or give a timeout.
 * - Kick, ban or unban a member.
 * - Warn a member and view all active cooldowns.
 * Every action is written to the staff-logs channel.
 */

const STAFF_ROLES = [
  'TNT・Founder',
  'TNT・Leader',
  'TNT・Co-Leader',
  'TNT・Administrator',
  'TNT・Manager',
  'TNT・Moderator',
  'TNT・Recruiter',
  'TNT・Tester',
  'TNT・Staff',
];

const ACTION_LABEL = {
  cooldown: 'Remove Cooldown',
  untimeout: 'Remove Timeout',
  timeout: 'Timeout Member',
  kick: 'Kick Member',
  ban: 'Ban Member',
  unban: 'Unban User',
  warn: 'Warn Member',
  cooldowns: 'Active Cooldowns',
};

/** Action rows for the staff panel message. */
export function staffPanelRows() {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('staff:cooldown').setLabel('Remove Cooldown').setEmoji('🧹').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('staff:untimeout').setLabel('Remove Timeout').setEmoji('⏱️').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('staff:timeout').setLabel('Timeout Member').setEmoji('🔇').setStyle(ButtonStyle.Primary),
    ),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('staff:kick').setLabel('Kick Member').setEmoji('👢').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId('staff:ban').setLabel('Ban Member').setEmoji('🔨').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId('staff:unban').setLabel('Unban User').setEmoji('🔓').setStyle(ButtonStyle.Success),
    ),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('staff:warn').setLabel('Warn Member').setEmoji('⚠️').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('staff:cooldowns').setLabel('Active Cooldowns').setEmoji('📋').setStyle(ButtonStyle.Secondary),
    ),
  ];
}

/** Action rows for the staff ops panel message. */
export function staffOpsRows() {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('staff:schedule').setLabel('Schedule Announce').setEmoji('📅').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('staff:analytics').setLabel('App Analytics').setEmoji('📊').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('staff:attendance').setLabel('Staff Attendance').setEmoji('👥').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('staff:achievements').setLabel('Achievements').setEmoji('🏆').setStyle(ButtonStyle.Secondary),
    ),
  ];
}

function roleByName(guild, name) {
  return guild.roles.cache.find((role) => role.name === name) ?? null;
}

function isStaff(interaction) {
  try {
    if (interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) return true;
  } catch (e) { console.error('isStaff memberPermissions failed:', e?.message); }
  const guild = interaction.guild;
  if (!guild) return false;
  return STAFF_ROLES.some((name) => {
    try {
      const role = roleByName(guild, name);
      return role && memberHasRole(interaction.member, role.id);
    } catch (e) { console.error('isStaff role check failed:', e?.message); return false; }
  });
}

function notice(text) {
  return tntNotice(text, { flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] }, dismiss: true });
}

async function deny(interaction, text) {
  if (interaction.deferred || interaction.replied) {
    await interaction.followUp(notice(text));
  } else {
    await interaction.reply(notice(text));
  }
}

async function finish(interaction, text) {
  if (interaction.deferred || interaction.replied) {
    await interaction.editReply(notice(text));
  } else {
    await interaction.reply(notice(text));
  }
}

function ensureCooldowns(store) {
  if (!store.data.recruitment) store.data.recruitment = { applications: {}, cooldowns: {} };
  if (!store.data.recruitment.cooldowns) store.data.recruitment.cooldowns = {};
  if (!store.data.recruitment.applications) store.data.recruitment.applications = {};
  return store.data.recruitment;
}

async function targetMember(guild, userId) {
  try {
    return await guild.members.fetch(userId);
  } catch {
    return null;
  }
}

async function botMember(guild) {
  return guild.members.me ?? (await guild.members.fetchMe());
}

/** Returns a problem text when the bot must not act on this member. */
async function guardTarget(guild, member, actorId, selfId) {
  if (member.id === selfId) return '⚠️ I cannot use this action on myself.';
  if (member.id === actorId) return '⚠️ You cannot use this action on yourself.';
  const me = await botMember(guild);
  if (me && member.roles.highest.position >= me.roles.highest.position) {
    return '⚠️ I cannot act on this member. Their role is the same as or higher than my highest role.';
  }
  return null;
}

/** Reads a duration like 30m, 1h, 2d. Returns milliseconds or null. */
function parseDuration(text) {
  const match = String(text ?? '').trim().toLowerCase().match(/^(\d+)\s*(s|m|h|d)?$/);
  if (!match) return null;
  const count = Number(match[1]);
  const unit = match[2] ?? 'm';
  const ms = count * { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }[unit];
  if (!count || ms < 1000 || ms > 28 * 86_400_000) return null;
  return ms;
}

async function logAction(store, guild, action, targetId, actorId, reason, details) {
  try {
    const att = ensureAttendance(store);
    const rec = att[actorId] || { count: 0, lastAt: 0, lastAction: '' };
    rec.count += 1;
    rec.lastAt = Date.now();
    rec.lastAction = action;
    att[actorId] = rec;
    store.save();
  } catch {}
  const channel =
    guild.channels.cache.find(
      (item) =>
        (item.type === ChannelType.GuildText || item.type === ChannelType.GuildAnnouncement) &&
        item.name.includes('staff-logs'),
    ) ?? null;
  if (!channel) return;
  const staffActionColor = {
    cooldown: COLORS.blue,
    untimeout: COLORS.cyan,
    timeout: COLORS.orange,
    kick: COLORS.red,
    ban: COLORS.darkRed,
    unban: COLORS.green,
    warn: COLORS.gold,
    cooldowns: COLORS.gold,
  }[action] ?? COLORS.gray;
  const embed = tntEmbed({ key: `staff log ${action}`, color: staffActionColor })
    .setTitle(`Staff Action — ${ACTION_LABEL[action] ?? action}`)
    .addFields(
      card('Target', `<@${targetId}>  •  \`${targetId}\``),
      card('Staff', `<@${actorId}>`),
    );
  if (reason) embed.addFields(card('Reason', short(reason, 1000)));
  if (details) embed.addFields(card('Details', short(details, 1000)));
  try {
    await channel.send(tntPayload(embed, { allowedMentions: { parse: [] } }));
  } catch (error) {
    console.error('Staff log failed:', error.message);
  }
}

/** Removes a cooldown record and gives the Applicant role back. */
async function doRemoveCooldown(guild, store, targetId) {
  const data = ensureCooldowns(store);
  const key = `${guild.id}:${targetId}`;
  const record = data.cooldowns[key] ?? null;
  const member = await targetMember(guild, targetId);
  const cooldownRole = roleByName(guild, 'TNT・Cooldown');
  const applicantRole = roleByName(guild, 'TNT・Applicant');
  const roleNotes = [];
  if (member) {
    try {
      if (cooldownRole && member.roles.cache.has(cooldownRole.id)) {
        await member.roles.remove(cooldownRole, 'Cooldown removed from staff panel');
        roleNotes.push('Removed the **TNT・Cooldown** role.');
      }
      if (applicantRole && !member.roles.cache.has(applicantRole.id)) {
        await member.roles.add(applicantRole, 'Cooldown removed from staff panel');
        roleNotes.push('Gave the **TNT・Applicant** role.');
      }
    } catch (error) {
      roleNotes.push(`Role change failed: ${error.message}`);
    }
  }
  if (!record) {
    return {
      ok: Boolean(roleNotes.length),
      text: roleNotes.length
        ? `No cooldown record was saved for this member.\n${roleNotes.join('\n')}`
        : 'This member has no cooldown record and no cooldown role to remove.',
    };
  }
  delete data.cooldowns[key];
  for (const app of Object.values(data.applications)) {
    if (app && app.guildId === guild.id && app.userId === targetId && app.cooldownUntil) {
      app.cooldownUntil = null;
    }
  }
  store.save();
  return {
    ok: true,
    text: `🧹 Cooldown removed. <@${targetId}> can apply again now.\n${roleNotes.join('\n')}`.trim(),
  };
}

async function doRemoveTimeout(guild, targetId, actorId, selfId) {
  const member = await targetMember(guild, targetId);
  if (!member) return { ok: false, text: '⚠️ This member is not in the server.' };
  const problem = await guardTarget(guild, member, actorId, selfId);
  if (problem) return { ok: false, text: problem };
  const had = typeof member.isCommunicationDisabled === 'function' ? member.isCommunicationDisabled() : Boolean(member.communicationDisabledUntilTimestamp);
  if (!had) return { ok: true, text: `ℹ️ <@${targetId}> has no active timeout. Nothing to remove.`, skipLog: true };
  await member.timeout(null, 'Timeout removed from staff panel');
  return { ok: true, text: `⏱️ Timeout removed. <@${targetId}> can talk again.` };
}

async function doTimeout(guild, targetId, actorId, selfId, ms, reason) {
  const member = await targetMember(guild, targetId);
  if (!member) return { ok: false, text: '⚠️ This member is not in the server.' };
  const problem = await guardTarget(guild, member, actorId, selfId);
  if (problem) return { ok: false, text: problem };
  await member.timeout(ms, reason || 'Timeout from staff panel');
  const until = Math.floor((Date.now() + ms) / 1000);
  return {
    ok: true,
    text: `🔇 <@${targetId}> is timed out until <t:${until}:f> (<t:${until}:R>).`,
    details: `Duration: ${msText(ms)}`,
  };
}

function msText(ms) {
  if (ms >= 86_400_000) return `${Math.round(ms / 86_400_000)} day(s)`;
  if (ms >= 3_600_000) return `${Math.round(ms / 3_600_000)} hour(s)`;
  if (ms >= 60_000) return `${Math.round(ms / 60_000)} minute(s)`;
  return `${Math.round(ms / 1000)} second(s)`;
}

async function doKick(guild, targetId, actorId, selfId, reason) {
  const member = await targetMember(guild, targetId);
  if (!member) return { ok: false, text: '⚠️ This member is not in the server.' };
  const problem = await guardTarget(guild, member, actorId, selfId);
  if (problem) return { ok: false, text: problem };
  await member.kick(reason || 'Kicked from staff panel');
  return { ok: true, text: `👢 <@${targetId}> was kicked from the server.` };
}

async function doBan(guild, targetId, actorId, selfId, reason, days) {
  const member = await targetMember(guild, targetId);
  if (member) {
    const problem = await guardTarget(guild, member, actorId, selfId);
    if (problem) return { ok: false, text: problem };
  } else if (targetId === selfId || targetId === actorId) {
    return { ok: false, text: '⚠️ I cannot use this action on that user.' };
  }
  const deleteMessageSeconds = Math.min(Math.max(days, 0), 7) * 86_400;
  await guild.members.ban(targetId, { reason: reason || 'Banned from staff panel', deleteMessageSeconds });
  return {
    ok: true,
    text: `🔨 <@${targetId}> was banned from the server.`,
    details: days > 0 ? `Deleted messages from the last ${Math.min(days, 7)} day(s).` : '',
  };
}

async function doUnban(guild, targetId, reason) {
  try {
    await guild.members.unban(targetId, reason || 'Unbanned from staff panel');
  } catch (error) {
    return { ok: false, text: `⚠️ Could not unban: ${error.message}` };
  }
  return { ok: true, text: `🔓 <@${targetId}> was unbanned and can join again.` };
}

function ensureWarns(store) {
  if (!store.data.warns) store.data.warns = {};
  return store.data.warns;
}
function ensureAttendance(store) {
  if (!store.data.attendance) store.data.attendance = {};
  return store.data.attendance;
}

async function doWarn(guild, client, store, targetId, reason) {
  const embed = tntEmbed({ key: 'staff warn', color: COLORS.gold })
    .setTitle('⚠️ TNT Warning')
    .setDescription(
      [
        '> You got a warning from the TNT staff team.',
        '',
        `**Reason:** ${short(reason, 1000)}`,
        '',
        'Please follow the team rules. More warnings can lead to a timeout or a ban.',
      ].join('\n'),
    );
  let dmSent = true;
  try {
    const user = await client.users.fetch(targetId);
    await user.send(tntPayload(embed, { allowedMentions: { parse: [] } }));
  } catch {
    dmSent = false;
  }

  // Warn escalation: 3 warnings -> 10 minute timeout.
  const warns = ensureWarns(store);
  const key = `${guild.id}:${targetId}`;
  const rec = warns[key] || { count: 0, lastAt: 0 };
  rec.count += 1;
  rec.lastAt = Date.now();
  warns[key] = rec;
  store.save();
  let extra = '';
  if (rec.count >= 3) {
    try {
      const member = await guild.members.fetch(targetId).catch(() => null);
      if (member) await member.timeout(10 * 60 * 1000, 'Auto-escalation: 3 warnings');
      extra = ` ⚠️ Auto-escalation: 3 warnings reached, timed out for 10 minutes.`;
    } catch (e) {
      extra = ` (Could not auto-timeout: ${e.message})`;
    }
    rec.count = 0;
    store.save();
  }
  return {
    ok: true,
    text: `⚠️ Warning saved for <@${targetId}> (${rec.count === 0 ? 3 : rec.count}/3).${dmSent ? ' The member got it in a DM.' : ' I could not send the DM (DMs closed), so tell them in person.'}${extra}`,
  };
}

async function activeCooldowns(guild, store) {
  const data = ensureCooldowns(store);
  const now = Date.now();
  const rows = Object.values(data.cooldowns)
    .filter((record) => record && record.guildId === guild.id && record.expiresAt > now)
    .sort((a, b) => a.expiresAt - b.expiresAt);
  if (!rows.length) return null;
  return rows
    .slice(0, 25)
    .map((record, index) => {
      const ends = `<t:${Math.floor(record.expiresAt / 1000)}:R>`;
      return `**${String(index + 1).padStart(2, '0')}**  <@${record.userId}>  •  ends ${ends}`;
    })
    .join('\n');
}

function buildModal(action, targetId) {
  const modal = new ModalBuilder().setCustomId(`staff:modal:${action}:${targetId}`);
  if (action === 'timeout') {
    modal.setTitle('Timeout Member').addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('duration')
          .setLabel('How long? Example: 30m, 1h, 2d')
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setMaxLength(10),
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('reason')
          .setLabel('Reason')
          .setStyle(TextInputStyle.Paragraph)
          .setRequired(true)
          .setMaxLength(500),
      ),
    );
  } else if (action === 'ban') {
    modal.setTitle('Ban Member').addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('reason')
          .setLabel('Reason')
          .setStyle(TextInputStyle.Paragraph)
          .setRequired(true)
          .setMaxLength(500),
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('days')
          .setLabel('Delete messages? Days (0 = no, max 7)')
          .setStyle(TextInputStyle.Short)
          .setRequired(false)
          .setValue('0')
          .setMaxLength(1),
      ),
    );
  } else {
    modal.setTitle(prettify(action)).addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('reason')
          .setLabel('Reason')
          .setStyle(TextInputStyle.Paragraph)
          .setRequired(true)
          .setMaxLength(500),
      ),
    );
  }
  return modal;
}

function prettify(action) {
  if (action === 'kick') return 'Kick Member';
  if (action === 'warn') return 'Warn Member';
  return ACTION_LABEL[action] ?? action;
}

/** Buttons on the staff panel. */
export async function handleStaffButton(interaction, store, client) {
  console.log('handleStaffButton entry:', interaction.customId);
  if (!isStaff(interaction)) {
    await interaction.reply(notice('🔒 Only TNT staff can use this panel.'));
    return;
  }
  const verb = interaction.customId.split(':')[1];
  const guild = interaction.guild;

  if (verb === 'cooldowns') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const list = await activeCooldowns(guild, store);
    if (!list) {
      await interaction.editReply(notice('📋 There are no active cooldowns right now.'));
    } else {
      const embed = tntEmbed({ key: 'staff cooldowns', color: COLORS.blue })
        .setTitle('Active Cooldowns')
        .setDescription(list);
      await interaction.editReply(tntPayload(embed, { allowedMentions: { parse: [] }, dismiss: true, flags: MessageFlags.Ephemeral }));
    }
    return;
  }

  if (verb === 'unban') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      const bans = await guild.bans.fetch();
      const options = [...bans.values()].slice(0, 25).map((ban) => ({
        label: `${ban.user.username}  •  ${ban.user.id}`.slice(0, 100),
        value: ban.user.id,
        description: ban.reason ? short(ban.reason, 100) : 'No reason saved',
      }));
      if (!options.length) {
        await interaction.editReply(notice('🔓 There are no banned users on this server.'));
        return;
      }
      const menu = new StringSelectMenuBuilder()
        .setCustomId('staff:unbanpick')
        .setPlaceholder('Select the banned user to unban')
        .setMinValues(1)
        .setMaxValues(1)
        .addOptions(options);
      const dismissRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('tnt:dismiss').setLabel('Dismiss').setEmoji('🗑️').setStyle(ButtonStyle.Secondary),
      );
      await interaction.editReply({
        content: `🔓 Pick the banned user to unban${bans.size > 25 ? ' (showing the first 25)' : ''}:`,
        components: [new ActionRowBuilder().addComponents(menu), dismissRow],
      });
    } catch (error) {
      await interaction.editReply(notice(`⚠️ Could not load the ban list: ${error.message}`));
    }
    return;
  }

  if (verb === 'automod') {
    await handleAutoModButton(interaction, store, client);
    return;
  }

  if (verb === 'schedule') {
    const modal = new ModalBuilder().setCustomId('staff:schedulemodal').setTitle('Schedule Announcement').addComponents(
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('channel').setLabel('Channel name or #channel').setStyle(TextInputStyle.Short).setRequired(true)),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('minutes').setLabel('In how many minutes?').setStyle(TextInputStyle.Short).setRequired(true)),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('text').setLabel('Message text').setStyle(TextInputStyle.Paragraph).setRequired(true)),
    );
    await interaction.showModal(modal);
    return;
  }

  if (verb === 'analytics') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const data = store.data.recruitment || { applications: {} };
    const apps = Object.values(data.applications || {});
    const total = apps.length;
    const byStatus = {};
    for (const a of apps) byStatus[a.status] = (byStatus[a.status] || 0) + 1;
    const passed = byStatus.passed || 0;
    const rejected = byStatus.rejected || 0;
    const failed = byStatus.failed || 0;
    const pending = total - passed - rejected - failed;
    const rate = total ? Math.round((passed / total) * 100) : 0;
    const lines = Object.entries(byStatus).map(([k,v]) => `${k}: ${v}`).join('\n') || 'No applications yet.';
    const embed = tntEmbed({ key: 'staff', color: COLORS.blue }).setTitle('Application Analytics').setDescription(`Total: ${total}\nPassed: ${passed}\nRejected: ${rejected}\nFailed: ${failed}\nPending/other: ${pending}\nPass rate: ${rate}%\n\n${lines}`);
    await interaction.editReply(tntPayload(embed, { allowedMentions: { parse: [] }, dismiss: true, flags: MessageFlags.Ephemeral }));
    return;
  }

  if (verb === 'attendance') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const att = store.data.attendance || {};
    const rows = Object.entries(att).sort((a,b) => b[1].lastAt - a[1].lastAt).slice(0,25).map(([id,r]) => `<@${id}> — ${r.count} actions — last ${r.lastAction} <t:${Math.floor(r.lastAt/1000)}:R>`);
    const text = rows.length ? rows.join('\n') : 'No staff activity recorded yet.';
    const embed = tntEmbed({ key: 'staff', color: COLORS.cyan }).setTitle('Staff Attendance').setDescription(text);
    await interaction.editReply(tntPayload(embed, { allowedMentions: { parse: [] }, dismiss: true, flags: MessageFlags.Ephemeral }));
    return;
  }

  if (verb === 'achievements') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const list = (store.data.achievements || []).slice(-20).reverse().map((a) => `• ${a.text} — <t:${Math.floor(a.at/1000)}:R>`).join('\n') || 'No achievements yet.';
    const embed = tntEmbed({ key: 'staff', color: COLORS.gold }).setTitle('Recent Achievements').setDescription(list);
    await interaction.editReply(tntPayload(embed, { allowedMentions: { parse: [] }, dismiss: true, flags: MessageFlags.Ephemeral }));
    return;
  }

  if (!['cooldown', 'untimeout', 'timeout', 'kick', 'ban', 'warn'].includes(verb)) {
    await interaction.reply(notice('Unknown staff action.'));
    return;
  }

  const menu = new UserSelectMenuBuilder()
    .setCustomId(`staff:pick:${verb}`)
    .setPlaceholder(`Select a member to ${prettify(verb).toLowerCase()}`)
    .setMinValues(1)
    .setMaxValues(1);
  await interaction.reply({
    content: `🔎 Pick the member for **${prettify(verb)}**:`,
    components: [new ActionRowBuilder().addComponents(menu)],
    flags: MessageFlags.Ephemeral,
  });
}

/** User select and ban select menus. */
export async function handleStaffSelect(interaction, store, client) {
  if (!isStaff(interaction)) {
    await interaction.reply(notice('🔒 Only TNT staff can use this panel.'));
    return;
  }
  const guild = interaction.guild;
  const targetId = interaction.values[0];
  const parts = interaction.customId.split(':');

  if (parts[1] === 'unbanpick') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const result = await doUnban(guild, targetId, `Unbanned by ${interaction.user.tag} (staff panel)`);
    await finish(interaction, result.text);
    if (result.ok) await logAction(store, guild, 'unban', targetId, interaction.user.id, 'Unbanned from staff panel', '');
    return;
  }

  if (parts[1] === 'automod') {
    await handleAutoModSelect(interaction, store, client);
    return;
  }

  const action = parts[2];
  if (['timeout', 'kick', 'ban', 'warn'].includes(action)) {
    await interaction.showModal(buildModal(action, targetId));
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  if (action === 'cooldown') {
    const result = await doRemoveCooldown(guild, store, targetId);
    await finish(interaction, result.text);
    if (result.ok) await logAction(store, guild, 'cooldown', targetId, interaction.user.id, 'Cooldown removed from staff panel', '');
    return;
  }
  if (action === 'untimeout') {
    try {
      const result = await doRemoveTimeout(guild, targetId, interaction.user.id, interaction.client.user.id);
      await finish(interaction, result.text);
      if (result.ok && !result.skipLog) await logAction(store, guild, 'untimeout', targetId, interaction.user.id, 'Timeout removed from staff panel', '');
    } catch (error) {
      await finish(interaction, `⚠️ Could not remove the timeout: ${error.message}`);
    }
    return;
  }
  await finish(interaction, 'Unknown staff action.');
}

/** Modals for timeout, kick, ban and warn. */
export async function handleStaffModal(interaction, store, client) {
  if (!isStaff(interaction)) {
    await interaction.reply(notice('🔒 Only TNT staff can use this panel.'));
    return;
  }
  const guild = interaction.guild;
  const parts = interaction.customId.split(':');
  if (parts[1] === 'automod') {
    await handleAutoModModal(interaction, store, client);
    return;
  }
  if (parts[1] === 'schedulemodal') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      const channelRef = interaction.fields.getTextInputValue('channel').trim();
      const minutes = Number(interaction.fields.getTextInputValue('minutes').trim());
      const text = interaction.fields.getTextInputValue('text').trim();
      const guild = interaction.guild;
      const channel = guild.channels.cache.find((c) => (c.type === ChannelType.GuildText || c.type === ChannelType.GuildAnnouncement) && (c.name === channelRef.replace(/^#/, '') || c.name.includes(channelRef.replace(/^#/, ''))));
      if (!channel) throw new Error('Channel not found.');
      if (!Number.isFinite(minutes) || minutes < 1 || minutes > 10080) throw new Error('Minutes must be between 1 and 10080.');
      const when = Date.now() + minutes * 60 * 1000;
      store.data.scheduled = store.data.scheduled || [];
      store.data.scheduled.push({ channelId: channel.id, guildId: guild.id, text, when, by: interaction.user.id });
      store.save();
      await interaction.editReply(tntNotice(`📅 Scheduled in <#${channel.id}> in ${minutes} minute(s).`));
    } catch (e) {
      await interaction.editReply(tntNotice(`⚠️ ${e.message}`));
    }
    return;
  }
  const action = parts[2];
  const targetId = parts[3];
  const reason = interaction.fields.getTextInputValue('reason')?.trim() || '';
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  try {
    if (action === 'timeout') {
      const raw = interaction.fields.getTextInputValue('duration');
      const ms = parseDuration(raw);
      if (!ms) {
        await finish(interaction, '⚠️ Bad duration. Use a number and a unit, like 30m, 1h or 2d. The longest is 28d.');
        return;
      }
      const result = await doTimeout(guild, targetId, interaction.user.id, interaction.client.user.id, ms, reason);
      await finish(interaction, result.text);
      if (result.ok) await logAction(store, guild, 'timeout', targetId, interaction.user.id, reason, result.details);
      return;
    }
    if (action === 'kick') {
      const result = await doKick(guild, targetId, interaction.user.id, interaction.client.user.id, reason);
      await finish(interaction, result.text);
      if (result.ok) await logAction(store, guild, 'kick', targetId, interaction.user.id, reason, '');
      return;
    }
    if (action === 'ban') {
      const days = Math.min(Math.max(Number.parseInt(interaction.fields.getTextInputValue('days') || '0', 10) || 0, 0), 7);
      const result = await doBan(guild, targetId, interaction.user.id, interaction.client.user.id, reason, days);
      await finish(interaction, result.text);
      if (result.ok) await logAction(store, guild, 'ban', targetId, interaction.user.id, reason, result.details);
      return;
    }
    if (action === 'warn') {
      const result = await doWarn(guild, client, store, targetId, reason);
      await finish(interaction, result.text);
      if (result.ok) await logAction(store, guild, 'warn', targetId, interaction.user.id, reason, '');
      return;
    }
    await finish(interaction, 'Unknown staff action.');
  } catch (error) {
    await finish(interaction, `⚠️ Action failed: ${error.message}`).catch(() => {});
  }
}
