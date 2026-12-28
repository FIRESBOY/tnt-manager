import { PermissionsBitField } from 'discord.js';

const MAX_ACTIONS = 20;

function clampInt(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function cleanText(value, max) {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  return String(value).replace(/\s+/g, ' ').trim().slice(0, max);
}

function cleanMultiline(value, max) {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  return String(value).replace(/\r\n/g, '\n').trim().slice(0, max);
}

function channelRef(value) {
  return cleanText(value, 100) || 'current';
}

function optionalRef(value) {
  const ref = cleanText(value, 100);
  if (!ref) return null;
  const lower = ref.toLowerCase();
  if (lower === 'null' || lower === 'none') return null;
  return ref;
}

const FLAG_NAMES = new Map(
  Object.keys(PermissionsBitField.Flags).map((name) => [name.toLowerCase(), name]),
);

function parsePermissions(raw, label) {
  if (!Array.isArray(raw)) return { error: `${label} must be a list of permission names.` };
  const names = [];
  for (const item of raw) {
    const key = typeof item === 'string' ? item.trim().toLowerCase() : '';
    const name = FLAG_NAMES.get(key);
    if (!name) return { error: `${label} has an unknown permission "${item}".` };
    if (!names.includes(name)) names.push(name);
  }
  return { value: names };
}

function parseColor(value, label) {
  if (value == null || value === '') return { value: null };
  if (typeof value === 'number') {
    if (Number.isInteger(value) && value >= 0 && value <= 0xffffff) return { value };
    return { error: `${label} must be a hex color like "#5865f2".` };
  }
  const text = String(value).trim().replace(/^#/, '').replace(/^0x/i, '');
  if (!/^[0-9a-f]{1,6}$/i.test(text)) return { error: `${label} must be a hex color like "#5865f2".` };
  return { value: parseInt(text, 16) };
}

function parseOverwrites(raw, label) {
  if (raw == null) return { value: [] };
  if (!Array.isArray(raw)) return { error: `${label} must be a list.` };
  if (raw.length > 25) return { error: `${label} can have at most 25 entries.` };
  const list = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!item || typeof item !== 'object') return { error: `${label}[${i}] must be an object.` };
    const role = cleanText(item.role, 100);
    if (!role) return { error: `${label}[${i}].role is required.` };
    const allow = item.allow == null ? { value: [] } : parsePermissions(item.allow, `${label}[${i}].allow`);
    if (allow.error) return { error: allow.error };
    const deny = item.deny == null ? { value: [] } : parsePermissions(item.deny, `${label}[${i}].deny`);
    if (deny.error) return { error: deny.error };
    if (!allow.value.length && !deny.value.length) {
      return { error: `${label}[${i}] needs at least one allow or deny permission.` };
    }
    list.push({ role, allow: allow.value, deny: deny.value });
  }
  return { value: list };
}

function cleanEmbed(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'embed must be an object.' };
  const embed = {};

  const title = cleanText(raw.title, 256);
  if (title) embed.title = title;
  const description = cleanMultiline(raw.description, 4096);
  if (description) embed.description = description;

  const color = parseColor(raw.color, 'embed.color');
  if (color.error) return { error: color.error };
  if (color.value != null) embed.color = color.value;

  if (raw.url != null && cleanText(raw.url, 500)) {
    const url = cleanText(raw.url, 500);
    if (!/^https?:\/\//i.test(url)) return { error: 'embed.url must start with http:// or https://.' };
    embed.url = url;
  }

  const image = cleanText(raw.image, 1000);
  const imageFile = cleanText(raw.imageFile, 200);
  if (image && imageFile) return { error: 'embed: use either image or imageFile, not both.' };
  if (image) {
    if (!/^https?:\/\//i.test(image)) return { error: 'embed.image must be an http(s) link.' };
    embed.image = image;
  }
  if (imageFile) {
    if (!/^assets\/[A-Za-z0-9._/-]+$/.test(imageFile) || imageFile.includes('..')) {
      return { error: 'embed.imageFile must be a path like "assets/banner.png".' };
    }
    embed.imageFile = imageFile;
  }

  const thumbnail = cleanText(raw.thumbnail, 1000);
  if (thumbnail) {
    if (!/^https?:\/\//i.test(thumbnail)) return { error: 'embed.thumbnail must be an http(s) link.' };
    embed.thumbnail = thumbnail;
  }

  const footer = cleanText(raw.footer, 2048);
  if (footer) embed.footer = footer;
  const author = cleanText(raw.author, 256);
  if (author) embed.author = author;
  if (raw.timestamp === true) embed.timestamp = true;

  if (raw.fields != null) {
    if (!Array.isArray(raw.fields)) return { error: 'embed.fields must be a list.' };
    if (raw.fields.length > 25) return { error: 'embed.fields can have at most 25 fields.' };
    const fields = [];
    for (let i = 0; i < raw.fields.length; i++) {
      const field = raw.fields[i];
      if (!field || typeof field !== 'object') return { error: `embed.fields[${i}] must be an object.` };
      const name = cleanText(field.name, 256);
      const value = cleanMultiline(field.value, 1024);
      if (!name) return { error: `embed.fields[${i}].name is required.` };
      if (!value) return { error: `embed.fields[${i}].value is required.` };
      fields.push({ name, value, inline: field.inline === true });
    }
    if (fields.length) embed.fields = fields;
  }

  if (Object.keys(embed).length === 0) return { error: 'embed is empty.' };
  return { embed };
}

const CHANNEL_TYPE_ALIASES = {
  text: 'text',
  voice: 'voice',
  category: 'category',
  forum: 'forum',
  announcement: 'announcement',
  news: 'announcement',
  stage: 'stage',
};

function validateAction(raw) {
  if (!raw || typeof raw !== 'object') return { error: 'each action must be an object.' };
  const type = typeof raw.type === 'string' ? raw.type.trim() : '';

  if (type === 'create_ticket_system') {
    const rawTypes = raw.ticketTypes == null ? [] : raw.ticketTypes;
    if (!Array.isArray(rawTypes)) return { error: 'ticketTypes must be a list.' };
    if (rawTypes.length > 5) return { error: 'ticketTypes can have at most 5 buttons.' };
    const ticketTypes = rawTypes
      .map((item) => {
        const label = cleanText(item && typeof item === 'object' ? item.label : item, 80);
        const emoji = item && typeof item === 'object' ? cleanText(item.emoji, 80) : '';
        if (!label) return null;
        return emoji ? { label, emoji } : { label };
      })
      .filter(Boolean);
    return {
      action: {
        type,
        panelChannel: channelRef(raw.panelChannel),
        categoryName: cleanText(raw.categoryName, 90) || 'Tickets',
        staffRoleName: cleanText(raw.staffRoleName, 90) || 'Staff',
        ticketTypes: ticketTypes.length ? ticketTypes : [{ label: 'Support', emoji: '🎫' }],
      },
    };
  }

  if (type === 'start_giveaway') {
    const prize = cleanText(raw.prize, 200);
    if (!prize) return { error: 'prize is required.' };
    return {
      action: {
        type,
        channel: channelRef(raw.channel),
        prize,
        durationMinutes: clampInt(raw.durationMinutes, 1, 10080, 60),
        winners: clampInt(raw.winners, 1, 20, 1),
        requiredRole: optionalRef(raw.requiredRole),
      },
    };
  }

  if (type === 'end_giveaway') {
    const giveawayId = cleanText(raw.giveawayId, 50);
    if (!giveawayId) return { error: 'giveawayId is required.' };
    return { action: { type, giveawayId } };
  }

  if (type === 'reroll_giveaway') {
    const giveawayId = cleanText(raw.giveawayId, 50);
    if (!giveawayId) return { error: 'giveawayId is required.' };
    return { action: { type, giveawayId, winners: clampInt(raw.winners, 1, 20, 1) } };
  }

  if (type === 'send_message') {
    const channel = cleanText(raw.channel, 100);
    if (!channel) return { error: 'channel is required.' };
    const content = cleanMultiline(raw.content, 2000);
    let embed;
    if (raw.embed != null) {
      const cleaned = cleanEmbed(raw.embed);
      if (cleaned.error) return { error: cleaned.error };
      embed = cleaned.embed;
    }
    if (!content && !embed) return { error: 'content or embed is required.' };
    const action = { type, channel, content };
    if (embed) action.embed = embed;
    return { action };
  }

  if (type === 'create_channel') {
    const name = cleanText(raw.name, 100);
    if (!name) return { error: 'name is required.' };
    const channelType = CHANNEL_TYPE_ALIASES[String(raw.channelType || 'text').trim().toLowerCase()];
    if (!channelType) return { error: `unknown channel type "${raw.channelType}".` };
    const action = { type, name, channelType };
    if (channelType !== 'category') {
      const category = optionalRef(raw.category);
      if (category) action.category = category;
      if (channelType === 'text' || channelType === 'announcement' || channelType === 'forum') {
        const topic = cleanMultiline(raw.topic, 1024);
        if (topic) action.topic = topic;
        if (raw.nsfw === true) action.nsfw = true;
        if (raw.slowmode != null) action.slowmode = clampInt(raw.slowmode, 0, 21600, 0);
      }
      if (channelType === 'voice' || channelType === 'stage') {
        if (raw.userLimit != null) action.userLimit = clampInt(raw.userLimit, 0, 99, 0);
      }
    }
    if (raw.private === true) action.private = true;
    const overwrites = parseOverwrites(raw.permissions, 'permissions');
    if (overwrites.error) return { error: overwrites.error };
    if (overwrites.value.length) action.permissions = overwrites.value;
    return { action };
  }

  if (type === 'edit_channel') {
    const channel = cleanText(raw.channel, 100);
    if (!channel) return { error: 'channel is required.' };
    const action = { type, channel };
    const name = cleanText(raw.name, 100);
    if (name) action.name = name;
    if (raw.topic != null) action.topic = cleanMultiline(raw.topic, 1024);
    if (raw.category != null) {
      const category = cleanText(raw.category, 100);
      if (category) action.category = category.toLowerCase() === 'none' ? 'none' : category;
    }
    if (raw.slowmode != null) action.slowmode = clampInt(raw.slowmode, 0, 21600, 0);
    if (raw.nsfw != null) action.nsfw = raw.nsfw === true;
    if (raw.userLimit != null) action.userLimit = clampInt(raw.userLimit, 0, 99, 0);
    if (Object.keys(action).length === 2) return { error: 'edit_channel needs at least one change.' };
    return { action };
  }

  if (type === 'edit_channel_permissions') {
    const channel = cleanText(raw.channel, 100);
    if (!channel) return { error: 'channel is required.' };
    const role = cleanText(raw.role, 100);
    if (!role) return { error: 'role is required.' };
    const allow = raw.allow == null ? { value: [] } : parsePermissions(raw.allow, 'allow');
    if (allow.error) return { error: allow.error };
    const deny = raw.deny == null ? { value: [] } : parsePermissions(raw.deny, 'deny');
    if (deny.error) return { error: deny.error };
    if (!allow.value.length && !deny.value.length) {
      return { error: 'edit_channel_permissions needs at least one allow or deny permission.' };
    }
    return { action: { type, channel, role, allow: allow.value, deny: deny.value } };
  }

  if (type === 'delete_channel') {
    const channel = cleanText(raw.channel, 100);
    if (!channel) return { error: 'channel is required.' };
    return { action: { type, channel } };
  }

  if (type === 'create_role') {
    const name = cleanText(raw.name, 100);
    if (!name) return { error: 'name is required.' };
    const color = parseColor(raw.color, 'color');
    if (color.error) return { error: color.error };
    const permissions = raw.permissions == null ? { value: [] } : parsePermissions(raw.permissions, 'permissions');
    if (permissions.error) return { error: permissions.error };
    const action = { type, name, hoist: raw.hoist === true, mentionable: raw.mentionable === true };
    if (color.value != null) action.color = color.value;
    if (permissions.value.length) action.permissions = permissions.value;
    return { action };
  }

  if (type === 'edit_role') {
    const role = cleanText(raw.role, 100);
    if (!role) return { error: 'role is required.' };
    const action = { type, role };
    const name = cleanText(raw.name, 100);
    if (name) action.name = name;
    if (raw.color != null) {
      const color = parseColor(raw.color, 'color');
      if (color.error) return { error: color.error };
      action.color = color.value ?? 0;
    }
    if (raw.hoist != null) action.hoist = raw.hoist === true;
    if (raw.mentionable != null) action.mentionable = raw.mentionable === true;
    if (raw.permissions != null) {
      const permissions = parsePermissions(raw.permissions, 'permissions');
      if (permissions.error) return { error: permissions.error };
      action.permissions = permissions.value;
    }
    if (Object.keys(action).length === 2) return { error: 'edit_role needs at least one change.' };
    return { action };
  }

  if (type === 'delete_role') {
    const role = cleanText(raw.role, 100);
    if (!role) return { error: 'role is required.' };
    return { action: { type, role } };
  }

  if (type === 'add_role' || type === 'remove_role') {
    const member = cleanText(raw.member, 100);
    if (!member) return { error: 'member is required.' };
    const role = cleanText(raw.role, 100);
    if (!role) return { error: 'role is required.' };
    return { action: { type, member, role } };
  }

  if (type === 'kick_member') {
    const member = cleanText(raw.member, 100);
    if (!member) return { error: 'member is required.' };
    return { action: { type, member, reason: cleanText(raw.reason, 300) || 'Requested from chat' } };
  }

  if (type === 'ban_member') {
    const member = cleanText(raw.member, 100);
    if (!member) return { error: 'member is required.' };
    return {
      action: {
        type,
        member,
        reason: cleanText(raw.reason, 300) || 'Requested from chat',
        deleteMessageSeconds: clampInt(raw.deleteMessageSeconds, 0, 604800, 0),
      },
    };
  }

  if (type === 'delete_messages') {
    const channel = cleanText(raw.channel, 100);
    if (!channel) return { error: 'channel is required.' };
    const action = { type, channel, count: clampInt(raw.count, 1, 100, 10) };
    const member = cleanText(raw.member, 100);
    if (member) action.member = member;
    const contains = cleanText(raw.contains, 200);
    if (contains) action.contains = contains;
    return { action };
  }

  return { error: `unknown action type "${type || '(missing)'}".` };
}

/**
 * Checks the raw JSON from the AI (or the built-in parser) before anything runs.
 * Returns { plan } on success or { error } on failure.
 */
export function validatePlan(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { error: 'The plan must be a JSON object.' };
  }
  const reply = typeof raw.reply === 'string' ? raw.reply.replace(/\s+/g, ' ').trim().slice(0, 1500) : '';
  if (!Array.isArray(raw.actions)) return { error: 'The plan has no "actions" list.' };
  if (raw.actions.length === 0) return { plan: { reply, actions: [] } };
  if (raw.actions.length > MAX_ACTIONS) {
    return { error: `The plan has too many actions (max ${MAX_ACTIONS}).` };
  }
  const actions = [];
  for (let i = 0; i < raw.actions.length; i++) {
    const result = validateAction(raw.actions[i]);
    if (result.error) return { error: `Action ${i + 1}: ${result.error}` };
    actions.push(result.action);
  }
  return { plan: { reply, actions } };
}

export function formatDuration(minutes) {
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'}`;
  if (minutes % 1440 === 0) {
    const days = minutes / 1440;
    return `${days} day${days === 1 ? '' : 's'}`;
  }
  if (minutes % 60 === 0) {
    const hours = minutes / 60;
    return `${hours} hour${hours === 1 ? '' : 's'}`;
  }
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

function channelLabel(value, currentWord = 'this channel') {
  return !value || value === 'current' ? currentWord : `"${value}"`;
}

/** Plain-language lines for the preview message. */
export function describePlan(plan) {
  return plan.actions.map((action) => {
    switch (action.type) {
      case 'create_ticket_system': {
        const panel = action.panelChannel === 'current' ? 'this channel' : action.panelChannel;
        const buttons = action.ticketTypes
          .map((type) => `${type.emoji ? `${type.emoji} ` : ''}${type.label}`)
          .join(', ');
        return `Create a ticket system in ${panel}: category "${action.categoryName}", staff role "${action.staffRoleName}", buttons: ${buttons}.`;
      }
      case 'start_giveaway': {
        const channel = action.channel === 'current' ? 'this channel' : action.channel;
        const role = action.requiredRole ? `, only for role ${action.requiredRole}` : '';
        return `Start a giveaway in ${channel}: "${action.prize}", ${formatDuration(action.durationMinutes)}, ${action.winners} winner${action.winners === 1 ? '' : 's'}${role}.`;
      }
      case 'end_giveaway':
        return `End giveaway ${action.giveawayId} now and pick the winners.`;
      case 'reroll_giveaway':
        return `Reroll giveaway ${action.giveawayId} and pick ${action.winners} new winner${action.winners === 1 ? '' : 's'}.`;
      case 'send_message': {
        const parts = [];
        if (action.content) parts.push('text');
        if (action.embed) {
          parts.push(action.embed.title ? `an embed "${action.embed.title}"` : 'an embed');
          if (action.embed.image || action.embed.imageFile) parts.push('an image');
        }
        return `Post a message in ${channelLabel(action.channel)} with ${parts.join(' and ')}.`;
      }
      case 'create_channel': {
        const extra = [];
        if (action.category) extra.push(`in category "${action.category}"`);
        if (action.private) extra.push('hidden from @everyone');
        return `Create ${action.channelType} channel "${action.name}"${extra.length ? ` ${extra.join(', ')}` : ''}.`;
      }
      case 'edit_channel': {
        const changes = Object.keys(action).filter((key) => key !== 'type' && key !== 'channel');
        return `Edit channel ${channelLabel(action.channel)}: change ${changes.join(', ')}.`;
      }
      case 'edit_channel_permissions': {
        const parts = [];
        if (action.allow.length) parts.push(`allow ${action.allow.join(', ')}`);
        if (action.deny.length) parts.push(`deny ${action.deny.join(', ')}`);
        return `Change permissions on ${channelLabel(action.channel)} for ${action.role}: ${parts.join('; ')}.`;
      }
      case 'delete_channel':
        return `Delete channel ${channelLabel(action.channel)} and its messages.`;
      case 'create_role': {
        const extra = [];
        if (action.permissions?.length) extra.push(`permissions: ${action.permissions.join(', ')}`);
        return `Create role "${action.name}"${extra.length ? ` (${extra.join('; ')})` : ''}.`;
      }
      case 'edit_role': {
        const changes = Object.keys(action).filter((key) => key !== 'type' && key !== 'role');
        return `Edit role "${action.role}": change ${changes.join(', ')}.`;
      }
      case 'delete_role':
        return `Delete role "${action.role}".`;
      case 'add_role':
        return `Give role "${action.role}" to member "${action.member}".`;
      case 'remove_role':
        return `Remove role "${action.role}" from member "${action.member}".`;
      case 'kick_member':
        return `Kick member "${action.member}". Reason: ${action.reason}.`;
      case 'ban_member':
        return `Ban member "${action.member}". Reason: ${action.reason}.`;
      case 'delete_messages': {
        const filters = [];
        if (action.member) filters.push(`from "${action.member}"`);
        if (action.contains) filters.push(`that contain "${action.contains}"`);
        return `Delete up to ${action.count} message${action.count === 1 ? '' : 's'} in ${channelLabel(action.channel)}${filters.length ? ` ${filters.join(' ')}` : ''}.`;
      }
      default:
        return `Unknown action: ${action.type}`;
    }
  });
}
