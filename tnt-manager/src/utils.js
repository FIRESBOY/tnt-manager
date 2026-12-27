import { ChannelType } from 'discord.js';

export function isTextChannel(channel) {
  return Boolean(
    channel &&
      (channel.type === ChannelType.GuildText || channel.type === ChannelType.GuildAnnouncement),
  );
}

/**
 * Accepts '<#id>', a channel id, '#name', 'name', 'current' or 'here'.
 * Threads resolve to their parent channel.
 */
export function resolveChannel(guild, ref, currentChannel) {
  const value = ref == null ? 'current' : String(ref).trim();
  if (!value || value.toLowerCase() === 'current' || value.toLowerCase() === 'here') {
    if (!currentChannel) return null;
    return currentChannel.isThread?.() ? (currentChannel.parent ?? null) : currentChannel;
  }
  const mention = value.match(/^<#(\d+)>$/);
  const id = mention ? mention[1] : /^\d{15,25}$/.test(value) ? value : null;
  if (id) return guild.channels.cache.get(id) ?? null;
  const name = value.replace(/^#/, '').trim().toLowerCase();
  return (
    guild.channels.cache.find(
      (channel) =>
        (channel.type === ChannelType.GuildText || channel.type === ChannelType.GuildAnnouncement) &&
        channel.name.toLowerCase() === name,
    ) ?? null
  );
}

/**
 * Accepts '<@&id>', a role id, '@name' or 'name'. Never resolves @everyone.
 */
export function resolveRole(guild, ref) {
  if (ref == null) return null;
  const value = String(ref).trim();
  if (!value) return null;
  const mention = value.match(/^<@&(\d+)>$/);
  const id = mention ? mention[1] : /^\d{15,25}$/.test(value) ? value : null;
  if (id) {
    const role = guild.roles.cache.get(id);
    return role && role.id !== guild.id ? role : null;
  }
  const name = value.replace(/^@/, '').trim().toLowerCase();
  if (name === 'everyone' || name === 'here') return null;
  return (
    guild.roles.cache.find((role) => role.id !== guild.id && role.name.toLowerCase() === name) ?? null
  );
}

/** Works with GuildMember and with the lighter member shape from interactions. */
export function memberHasRole(member, roleId) {
  if (!member || !roleId) return false;
  if (member.roles?.cache?.has) return member.roles.cache.has(roleId);
  if (Array.isArray(member.roles)) return member.roles.includes(roleId);
  return false;
}

export function slugify(text) {
  return String(text)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}
