import fs from 'node:fs';
import path from 'node:path';
import {
  AttachmentBuilder,
  ChannelType,
  EmbedBuilder,
  PermissionFlagsBits,
} from 'discord.js';
import { createTicketSystem } from './tickets.js';
import { endGiveaway, rerollGiveaway, startGiveaway } from './giveaways.js';
import { isTextChannel, resolveChannel, resolveRole } from './utils.js';

const CHANNEL_TYPES = {
  text: ChannelType.GuildText,
  voice: ChannelType.GuildVoice,
  category: ChannelType.GuildCategory,
  forum: ChannelType.GuildForum,
  announcement: ChannelType.GuildAnnouncement,
  stage: ChannelType.GuildStageVoice,
};

const REASON = 'Requested from chat';

function flags(names = []) {
  return names.map((name) => PermissionFlagsBits[name]).filter((value) => value !== undefined);
}

function resolveAnyChannel(guild, ref) {
  const value = String(ref ?? '').trim();
  if (!value) return null;
  const mention = value.match(/^<#(\d+)>$/);
  const id = mention ? mention[1] : /^\d{15,25}$/.test(value) ? value : null;
  if (id) return guild.channels.cache.get(id) ?? null;
  const name = value.replace(/^#/, '').trim().toLowerCase();
  return (
    guild.channels.cache.find(
      (channel) => channel.type !== ChannelType.GuildCategory && channel.name.toLowerCase() === name,
    ) ?? null
  );
}

function resolveCategory(guild, ref) {
  const value = String(ref ?? '').trim();
  if (!value) return null;
  const mention = value.match(/^<#(\d+)>$/);
  const id = mention ? mention[1] : /^\d{15,25}$/.test(value) ? value : null;
  if (id) {
    const channel = guild.channels.cache.get(id);
    return channel?.type === ChannelType.GuildCategory ? channel : null;
  }
  const name = value.replace(/^#/, '').trim().toLowerCase();
  return (
    guild.channels.cache.find(
      (channel) => channel.type === ChannelType.GuildCategory && channel.name.toLowerCase() === name,
    ) ?? null
  );
}

/** Merges "private" and the permissions list into one overwrite list. */
function buildOverwrites(guild, action) {
  const merged = new Map();
  const add = (id, allow = [], deny = []) => {
    const entry = merged.get(id) ?? { id, allow: [], deny: [] };
    for (const flag of allow) if (!entry.allow.includes(flag)) entry.allow.push(flag);
    for (const flag of deny) if (!entry.deny.includes(flag)) entry.deny.push(flag);
    merged.set(id, entry);
  };

  if (action.private) add(guild.roles.everyone.id, [], [PermissionFlagsBits.ViewChannel]);

  for (const entry of action.permissions ?? []) {
    let id;
    if (entry.role.toLowerCase() === 'everyone') {
      id = guild.roles.everyone.id;
    } else {
      const role = resolveRole(guild, entry.role);
      if (!role) throw new Error(`I could not find the role "${entry.role}".`);
      id = role.id;
    }
    add(id, flags(entry.allow), flags(entry.deny));
  }
  return [...merged.values()];
}

function assetFile(relPath) {
  const assetsDir = path.resolve(process.cwd(), 'assets');
  const full = path.resolve(process.cwd(), relPath);
  if (!full.startsWith(assetsDir + path.sep)) {
    throw new Error(`Asset "${relPath}" must be inside the assets folder.`);
  }
  if (!fs.existsSync(full)) throw new Error(`Asset "${relPath}" was not found in the assets folder.`);
  return new AttachmentBuilder(full, { name: path.basename(full) });
}

function buildEmbed(embed) {
  const builder = new EmbedBuilder();
  if (embed.title) builder.setTitle(embed.title);
  if (embed.description) builder.setDescription(embed.description);
  builder.setColor(embed.color ?? 0x5865f2);
  if (embed.url) builder.setURL(embed.url);
  if (embed.fields?.length) {
    builder.addFields(embed.fields.map((field) => ({ ...field, inline: Boolean(field.inline) })));
  }
  if (embed.footer) builder.setFooter({ text: embed.footer });
  if (embed.author) builder.setAuthor({ name: embed.author });
  if (embed.timestamp) builder.setTimestamp();
  if (embed.image) builder.setImage(embed.image);
  if (embed.thumbnail) builder.setThumbnail(embed.thumbnail);
  return builder;
}

async function resolveMember(guild, ref) {
  const value = String(ref ?? '').trim();
  if (!value) return null;
  const mention = value.match(/^<@!?(\d+)>$/);
  const id = mention ? mention[1] : /^\d{15,25}$/.test(value) ? value : null;
  if (id) {
    return guild.members.fetch(id).catch(() => null);
  }
  const query = value.replace(/^@/, '').trim();
  const lower = query.toLowerCase();
  const results = await guild.members.fetch({ query, limit: 10 }).catch(() => null);
  if (!results) return null;
  return (
    [...results.values()].find(
      (member) =>
        member.user.username.toLowerCase() === lower ||
        member.user.tag.toLowerCase() === lower ||
        (member.nickname ?? '').toLowerCase() === lower,
    ) ?? null
  );
}

async function sendMessage({ guild, currentChannel, action }) {
  const channel = resolveChannel(guild, action.channel, currentChannel);
  if (!channel || !isTextChannel(channel)) {
    return { ok: false, message: `I could not find a text channel named "${action.channel}".` };
  }
  const payload = { allowedMentions: { parse: [] } };
  if (action.content) payload.content = action.content;
  if (action.embed) {
    const builder = buildEmbed(action.embed);
    if (action.embed.imageFile) {
      const file = assetFile(action.embed.imageFile);
      payload.files = [file];
      builder.setImage(`attachment://${file.name}`);
    }
    payload.embeds = [builder];
  }
  const message = await channel.send(payload);
  return { ok: true, message: `Posted a message in <#${channel.id}> (${message.url}).` };
}

async function createChannel({ guild, action }) {
  const type = CHANNEL_TYPES[action.channelType];
  const options = { name: action.name, type, reason: REASON };

  if (type !== ChannelType.GuildCategory && action.category) {
    const category = resolveCategory(guild, action.category);
    if (!category) {
      return { ok: false, message: `I could not find a category named "${action.category}".` };
    }
    options.parent = category.id;
  }

  if (type === ChannelType.GuildText || type === ChannelType.GuildAnnouncement || type === ChannelType.GuildForum) {
    if (action.topic) options.topic = action.topic;
    if (action.nsfw) options.nsfw = true;
    if (action.slowmode) options.rateLimitPerUser = action.slowmode;
  }
  if ((type === ChannelType.GuildVoice || type === ChannelType.GuildStageVoice) && action.userLimit) {
    options.userLimit = action.userLimit;
  }

  const overwrites = buildOverwrites(guild, action);
  if (overwrites.length) options.permissionOverwrites = overwrites;

  const channel = await guild.channels.create(options);
  return { ok: true, message: `Created ${action.channelType} channel "${channel.name}" (<#${channel.id}>).` };
}

async function editChannel({ guild, action }) {
  const channel = resolveAnyChannel(guild, action.channel);
  if (!channel) return { ok: false, message: `I could not find a channel named "${action.channel}".` };

  const options = {};
  if (action.name !== undefined) options.name = action.name;

  if (channel.type !== ChannelType.GuildCategory) {
    if (action.topic !== undefined) options.topic = action.topic || null;
    if (action.slowmode !== undefined) options.rateLimitPerUser = action.slowmode;
    if (action.nsfw !== undefined) options.nsfw = action.nsfw;
    if (action.userLimit !== undefined) options.userLimit = action.userLimit;
    if (action.category !== undefined) {
      if (action.category === 'none') {
        options.parent = null;
      } else {
        const category = resolveCategory(guild, action.category);
        if (!category) {
          return { ok: false, message: `I could not find a category named "${action.category}".` };
        }
        options.parent = category.id;
      }
    }
  }

  if (Object.keys(options).length === 0) {
    return { ok: false, message: `There is nothing I can change on "${channel.name}".` };
  }
  await channel.edit(options);
  return { ok: true, message: `Edited channel "${channel.name}" (<#${channel.id}>): ${Object.keys(options).join(', ')}.` };
}

async function editChannelPermissions({ guild, action }) {
  const channel = resolveAnyChannel(guild, action.channel);
  if (!channel) return { ok: false, message: `I could not find a channel named "${action.channel}".` };

  let targetId;
  let label;
  if (action.role.toLowerCase() === 'everyone') {
    targetId = guild.roles.everyone.id;
    label = '@everyone';
  } else {
    const role = resolveRole(guild, action.role);
    if (!role) return { ok: false, message: `I could not find the role "${action.role}".` };
    targetId = role.id;
    label = `@${role.name}`;
  }
  const edit = {};
  if (action.allow.length) edit.allow = action.allow;
  if (action.deny.length) edit.deny = action.deny;
  await channel.permissionOverwrites.edit(targetId, edit, { reason: REASON });
  return { ok: true, message: `Updated permissions on <#${channel.id}> for ${label}.` };
}

async function deleteChannel({ guild, action }) {
  const channel = resolveAnyChannel(guild, action.channel);
  if (!channel) return { ok: false, message: `I could not find a channel named "${action.channel}".` };
  const name = channel.name;
  await channel.delete(REASON);
  return { ok: true, message: `Deleted channel "${name}".` };
}

async function createRole({ guild, action }) {
  const options = { name: action.name, reason: REASON };
  if (action.color != null) options.color = action.color;
  if (action.hoist !== undefined) options.hoist = action.hoist;
  if (action.mentionable !== undefined) options.mentionable = action.mentionable;
  if (action.permissions?.length) options.permissions = flags(action.permissions);
  const role = await guild.roles.create(options);
  return { ok: true, message: `Created role @${role.name}.` };
}

async function editRole({ guild, action }) {
  const role = resolveRole(guild, action.role);
  if (!role) return { ok: false, message: `I could not find the role "${action.role}".` };
  if (role.managed) {
    return { ok: false, message: `Role @${role.name} belongs to a bot or integration, so I cannot edit it.` };
  }
  const options = {};
  if (action.name !== undefined) options.name = action.name;
  if (action.color !== undefined) options.color = action.color;
  if (action.hoist !== undefined) options.hoist = action.hoist;
  if (action.mentionable !== undefined) options.mentionable = action.mentionable;
  if (action.permissions !== undefined) options.permissions = flags(action.permissions);
  await role.edit(options, REASON);
  return { ok: true, message: `Edited role @${role.name}: ${Object.keys(options).join(', ')}.` };
}

async function deleteRole({ guild, action }) {
  const role = resolveRole(guild, action.role);
  if (!role) return { ok: false, message: `I could not find the role "${action.role}".` };
  if (role.managed) {
    return { ok: false, message: `Role @${role.name} belongs to a bot or integration, so I cannot delete it.` };
  }
  try {
    await role.delete(REASON);
  } catch (error) {
    return {
      ok: false,
      message: `I could not delete @${role.name} (${error.message}). My role must be above it.`,
    };
  }
  return { ok: true, message: `Deleted role @${role.name}.` };
}

async function addOrRemoveRole({ guild, action }) {
  const member = await resolveMember(guild, action.member);
  if (!member) return { ok: false, message: `I could not find the member "${action.member}".` };
  const role = resolveRole(guild, action.role);
  if (!role) return { ok: false, message: `I could not find the role "${action.role}".` };
  if (role.managed) {
    return { ok: false, message: `Role @${role.name} belongs to a bot or integration, so I cannot assign it.` };
  }
  const name = member.user.username;
  if (action.type === 'add_role') {
    await member.roles.add(role, REASON);
    return { ok: true, message: `Gave @${role.name} to ${name}.` };
  }
  await member.roles.remove(role, REASON);
  return { ok: true, message: `Removed @${role.name} from ${name}.` };
}

async function kickMember({ guild, action }) {
  const member = await resolveMember(guild, action.member);
  if (!member) return { ok: false, message: `I could not find the member "${action.member}".` };
  if (!member.kickable) {
    return {
      ok: false,
      message: `I cannot kick ${member.user.username}. My role must be higher, or the member is the server owner.`,
    };
  }
  await member.kick(action.reason);
  return { ok: true, message: `Kicked ${member.user.tag}.` };
}

async function banMember({ guild, action }) {
  const member = await resolveMember(guild, action.member);
  if (!member) return { ok: false, message: `I could not find the member "${action.member}".` };
  if (!member.bannable) {
    return {
      ok: false,
      message: `I cannot ban ${member.user.username}. My role must be higher, or the member is the server owner.`,
    };
  }
  await guild.members.ban(member.id, {
    deleteMessageSeconds: action.deleteMessageSeconds ?? 0,
    reason: action.reason,
  });
  return { ok: true, message: `Banned ${member.user.tag}.` };
}

async function deleteMessages({ guild, currentChannel, action }) {
  const channel = resolveChannel(guild, action.channel, currentChannel);
  if (!channel || !isTextChannel(channel)) {
    return { ok: false, message: `I could not find a text channel named "${action.channel}".` };
  }

  let targetMember = null;
  if (action.member) {
    targetMember = await resolveMember(guild, action.member);
    if (!targetMember) return { ok: false, message: `I could not find the member "${action.member}".` };
  }

  const fetchLimit = Math.min(100, action.count * (targetMember || action.contains ? 5 : 1));
  const fetched = await channel.messages.fetch({ limit: fetchLimit });
  let list = [...fetched.values()];
  if (targetMember) list = list.filter((message) => message.author.id === targetMember.id);
  if (action.contains) {
    const needle = action.contains.toLowerCase();
    list = list.filter((message) => message.content.toLowerCase().includes(needle));
  }
  list = list.slice(0, action.count);
  if (list.length === 0) {
    return { ok: true, message: `No matching messages to delete in <#${channel.id}>.` };
  }

  const twoWeeks = 14 * 24 * 60 * 60 * 1000;
  const recent = list.filter((message) => Date.now() - message.createdTimestamp < twoWeeks);
  const old = list.filter((message) => Date.now() - message.createdTimestamp >= twoWeeks);

  let deleted = 0;
  if (recent.length === 1) {
    try {
      await recent[0].delete();
      deleted += 1;
    } catch {
      // Message was already gone.
    }
  } else if (recent.length > 1) {
    const removed = await channel.bulkDelete(recent, true);
    deleted += removed.size;
  }
  for (const message of old) {
    try {
      await message.delete();
      deleted += 1;
    } catch {
      // Message was already gone.
    }
  }
  return { ok: true, message: `Deleted ${deleted} message${deleted === 1 ? '' : 's'} in <#${channel.id}>.` };
}

/** Runs one validated action in one server. Returns { ok, message }. */
export async function runAction(ctx) {
  const { action } = ctx;
  switch (action.type) {
    case 'create_ticket_system':
      return createTicketSystem({
        guild: ctx.guild,
        currentChannel: ctx.currentChannel,
        action,
        store: ctx.store,
        client: ctx.client,
      });
    case 'start_giveaway':
      return startGiveaway({
        guild: ctx.guild,
        currentChannel: ctx.currentChannel,
        action,
        store: ctx.store,
        client: ctx.client,
        hostId: ctx.member?.id ?? null,
      });
    case 'end_giveaway':
      return endGiveaway(ctx.client, ctx.store, action.giveawayId);
    case 'reroll_giveaway':
      return rerollGiveaway(ctx.client, ctx.store, action.giveawayId, action.winners);
    case 'send_message':
      return sendMessage(ctx);
    case 'create_channel':
      return createChannel(ctx);
    case 'edit_channel':
      return editChannel(ctx);
    case 'edit_channel_permissions':
      return editChannelPermissions(ctx);
    case 'delete_channel':
      return deleteChannel(ctx);
    case 'create_role':
      return createRole(ctx);
    case 'edit_role':
      return editRole(ctx);
    case 'delete_role':
      return deleteRole(ctx);
    case 'add_role':
    case 'remove_role':
      return addOrRemoveRole(ctx);
    case 'kick_member':
      return kickMember(ctx);
    case 'ban_member':
      return banMember(ctx);
    case 'delete_messages':
      return deleteMessages(ctx);
    default:
      return { ok: false, message: `Unknown action "${action.type}".` };
  }
}
