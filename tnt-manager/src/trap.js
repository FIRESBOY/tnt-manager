import { ChannelType, PermissionFlagsBits } from 'discord.js';
import { memberHasRole } from './utils.js';
import { COLORS, RULE, card, tntEmbed, tntPayload } from './theme.js';

const STAFF_ROLES = [
  'TNT・Founder', 'TNT・Leader', 'TNT・Co-Leader', 'TNT・Administrator',
  'TNT・Manager', 'TNT・Moderator', 'TNT・Recruiter', 'TNT・Tester', 'TNT・Staff',
];

function roleByName(guild, name) {
  return guild.roles.cache.find((role) => role.name === name) ?? null;
}

export function isStaffMember(member, guild) {
  if (!member) return false;
  if (member.permissions?.has?.(PermissionFlagsBits.ManageGuild)) return true;
  if (!guild) return false;
  return STAFF_ROLES.some((name) => {
    const role = roleByName(guild, name);
    return role && memberHasRole(member, role.id);
  });
}

export function isTrapChannel(channel) {
  if (!channel) return false;
  const name = String(channel.name || '').toLowerCase();
  // Log channels such as anti-raid-logs are never traps.
  if (name.includes('log')) return false;
  return name.includes('trap') || name.includes('anti-raid') || name.includes('anti raid');
}

function trapCount(store, guildId) {
  if (!store.data.antiraid) store.data.antiraid = {};
  if (!Array.isArray(store.data.antiraid.triggers)) store.data.antiraid.triggers = [];
  return store.data.antiraid.triggers.filter((t) => t.guildId === guildId).length;
}

export function trapPanelPayload(store, guild) {
  const count = trapCount(store, guild.id);
  const embed = tntEmbed({ key: 'trap', color: COLORS.darkRed })
    .setTitle('🪤 Channel Protected by Anti-Raid Trap')
    .setDescription(
      [
        '> **⛔ Do not post any message in this channel.**',
        '> Every message is deleted instantly and its author is sanctioned automatically.',
        '',
        RULE,
      ].join('\n'),
    )
    .addFields(
      card('Sanctions applied', '🔴 **Every message** — Kick + cleanup'),
      card(
        'Purpose of this channel',
        'Compromised accounts spread campaigns (fraudulent links, token theft, mass advertising) across every channel at once. This decoy channel spots and neutralizes them before they reach members.',
      ),
      card(
        'Good to know',
        [
          '• Staff members are never sanctioned.',
          '• The channel can be renamed or moved without affecting the protection.',
          '• To turn it off: ask a Founder or Leader.',
        ].join('\n'),
      ),
      card('This server', `**${count}** trap(s) triggered`),
    );
  return tntPayload(embed, { allowedMentions: { parse: [] }, dismiss: false });
}


export async function handleTrapMessage(message, store, client) {
  const guild = message.guild;
  const member = message.member;
  if (!member) return false;
  if (isStaffMember(member, guild)) return false; // staff never sanctioned

  // Delete the message.
  try { await message.delete(); } catch (e) { console.error('trap delete failed:', e.message); }

  // Kick the member.
  try {
    await member.kick('Anti-raid trap: posted in protected channel');
  } catch (e) {
    console.error('trap kick failed:', e.message);
  }

  // Record trigger.
  try {
    if (!store.data.antiraid) store.data.antiraid = {};
    if (!Array.isArray(store.data.antiraid.triggers)) store.data.antiraid.triggers = [];
    store.data.antiraid.triggers.unshift({ guildId: guild.id, userId: message.author.id, at: Date.now() });
    store.data.antiraid.triggers = store.data.antiraid.triggers.slice(0, 200);
    store.save();
  } catch (e) { console.error('trap store failed:', e.message); }

  // Log.
  try {
    const candidates = guild.channels.cache.filter(
      (c) =>
        (c.type === ChannelType.GuildText || c.type === ChannelType.GuildAnnouncement) &&
        !isTrapChannel(c) &&
        String(c.name || '').toLowerCase().includes('log'),
    );
    const lowerName = (c) => String(c.name || '').toLowerCase();
    const logChannel =
      candidates.find((c) => lowerName(c).includes('anti-raid') || lowerName(c).includes('anti raid')) ??
      candidates.find((c) => lowerName(c).includes('staff-log')) ??
      candidates.find((c) => lowerName(c).includes('mod-log')) ??
      candidates.find((c) => lowerName(c).includes('ticket-log')) ??
      null;
    if (logChannel) {
      const embed = tntEmbed({ key: 'trap', color: COLORS.darkRed })
        .setTitle('🪤 Anti-Raid Trap Triggered')
        .setDescription(
          `A non-staff member posted in the trap channel and was kicked.\n\n` +
            `**User:** <@${message.author.id}> (${message.author.tag})\n` +
            `**Channel:** <#${message.channelId}>\n` +
            `**Content:** ${String(message.content || '').slice(0, 500) || '(empty)'}\n` +
            `**Time:** <t:${Math.floor(Date.now() / 1000)}:f>`,
        );
      await logChannel.send(tntPayload(embed, { allowedMentions: { parse: [] } })).catch(() => {});
    }
  } catch (e) { console.error('trap log failed:', e.message); }

  return true;
}

export async function ensureTrapChannel(guild) {
  // Find a "get started" category.
  let category = guild.channels.cache.find(
    (c) =>
      c.type === ChannelType.GuildCategory &&
      (c.name.toLowerCase().includes('get started') ||
        c.name.toLowerCase().includes('get starter') ||
        c.name.toLowerCase().includes('get-started')),
  );
  // Fallback: any category containing 'start'.
  if (!category) {
    category = guild.channels.cache.find(
      (c) => c.type === ChannelType.GuildCategory && c.name.toLowerCase().includes('start'),
    );
  }

  // Find existing trap channel.
  let channel = guild.channels.cache.find(
    (c) =>
      (c.type === ChannelType.GuildText || c.type === ChannelType.GuildAnnouncement) &&
      isTrapChannel(c),
  );
  if (channel) return { channel, created: false };

  // Create one.
  try {
    const options = {
      name: '🪤・anti-raid',
      type: ChannelType.GuildText,
      reason: 'Anti-raid trap channel',
      topic: 'Do not post here. This channel is a trap.',
    };
    if (category) options.parent = category.id;
    channel = await guild.channels.create(options);
    return { channel, created: true };
  } catch (e) {
    console.error('trap channel create failed:', e.message);
    return { channel: null, created: false };
  }
}
