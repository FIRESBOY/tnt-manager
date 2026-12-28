import { COLORS, tntEmbed, tntPayload } from './theme.js';

/** Color from "#rrggbb" or a number. */
function parseColor(value, fallback = COLORS.dark) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const text = String(value ?? '').trim();
  if (/^#[0-9a-f]{6}$/i.test(text)) return Number.parseInt(text.slice(1), 16);
  if (/^#[0-9a-f]{3}$/i.test(text)) {
    const s = text.slice(1);
    return Number.parseInt(s[0] + s[0] + s[1] + s[1] + s[2] + s[2], 16);
  }
  return fallback;
}

/**
 * Builds the Discord payload for an announcement job.
 * A job with a title or description is sent as a TNT card. A job with only
 * text is sent as a plain message.
 */
export function announcementPayload(job) {
  const text = String(job.text ?? '').trim();
  const title = String(job.title ?? '').trim();
  const description = String(job.description ?? '').trim();
  if (!title && !description) {
    return { content: text || '(empty announcement)', allowedMentions: { parse: [] } };
  }
  const embed = tntEmbed({ key: 'generic', color: parseColor(job.color) })
    .setTitle(title.slice(0, 250) || 'Announcement')
    .setDescription((description || text).slice(0, 4096));
  return tntPayload(embed, { content: text && description ? text : undefined, allowedMentions: { parse: [] } });
}

/** Sends one announcement job to its channel. Returns the channel id. */
export async function sendAnnouncement(client, job) {
  const guild = client.guilds.cache.get(job.guildId);
  if (!guild) throw new Error('Server not found.');
  const channel = guild.channels.cache.get(job.channelId) ?? (await guild.channels.fetch(job.channelId).catch(() => null));
  if (!channel || typeof channel.send !== 'function') throw new Error('Channel not found.');
  await channel.send(announcementPayload(job));
  return channel.id;
}
