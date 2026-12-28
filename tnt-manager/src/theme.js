import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  EmbedBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  SeparatorBuilder,
  SeparatorSpacingSize,
  TextDisplayBuilder,
} from 'discord.js';
import { fileURLToPath } from 'node:url';

/**
 * Shared TNT look (v4, "FireMC" style, Components V2):
 * - Clean dark card. No banner image. The text carries the design:
 *   emoji heading (## 🎉 Title), blockquote callouts (> ✨ text), emoji
 *   bullet lists, thin separators, subtext (-# note), link buttons and
 *   dropdown menus ("Make a selection").
 * - tntEmbed() still builds an EmbedBuilder, so old call sites keep working.
 *   tntPayload() turns that embed into the text card message.
 */

export const COLORS = {
  dark: 0x1e2129,
  red: 0xed4245,
  darkRed: 0xb02a2e,
  gold: 0xf2c14e,
  green: 0x57f287,
  blue: 0x5865f2,
  purple: 0x9b59b6,
  orange: 0xe67e22,
  gray: 0x6b7280,
  cyan: 0x1abc9c,
  pink: 0xeb459e,
  teal: 0x11806a,
  indigo: 0x4752c4,
};

export const MOTTO = 'Dominant every server we play.';
export const DIVIDER = '──────────────────────────';
export const RULE = '──────────────────────────────';

/** Total text that Discord allows across all text parts of one message. */
const TEXT_LIMIT = 4000;

const BANNER_KEYS = [
  'welcome',
  'join',
  'info',
  'rules',
  'verify',
  'announce',
  'apply',
  'status',
  'queue',
  'schedule',
  'results',
  'reapply',
  'roster',
  'perks',
  'staff',
  'trap',
  'generic',
  'ticket',
  'recruit',
  'giveaway',
  'plan',
];

/** Panels use the short footer "TNT • key" so the bot can find them again. */
const PANEL_KEYS = new Set([
  'welcome',
  'info',
  'rules',
  'verify',
  'announce',
  'apply',
  'status',
  'queue',
  'schedule',
  'results',
  'reapply',
  'roster',
  'perks',
  'staff',
  'staff-automod',
  'staff-ops',
  'trap',
]);

/** Emoji that leads the heading of a card, based on its key. */
const TITLE_EMOJI = {
  welcome: '🎉',
  join: '👋',
  info: '📘',
  rules: '📜',
  verify: '✅',
  announce: '📣',
  apply: '📝',
  status: '📋',
  queue: '⏳',
  schedule: '🗓️',
  results: '🏆',
  reapply: '🔁',
  roster: '🎖️',
  perks: '🎁',
  staff: '🛠️',
  staffOps: '⚙️',
  trap: '🪤',
  ticket: '🎫',
  recruit: '🛡️',
  giveaway: '🎁',
  plan: '🗂️',
  generic: '✨',
  faq: '❓',
};

/** Picks the banner key for an embed, based on its key. */
export function bannerKeyFor(key = '') {
  const k = String(key).toLowerCase().trim();
  if (BANNER_KEYS.includes(k)) return k;
  if (k.startsWith('g_')) return 'giveaway';
  if (k.startsWith('ticket')) return 'ticket';
  if (k.startsWith('job') || k.startsWith('plan')) return 'plan';
  if (k.startsWith('roster')) return 'roster';
  if (k.startsWith('status')) return 'status';
  if (k.startsWith('queue')) return 'queue';
  if (k.startsWith('result')) return 'results';
  if (k.startsWith('staff')) return 'staff';
  if (/^(application|review|reject|fail|cooldown)/.test(k)) return 'recruit';
  return 'generic';
}

export function bannerFile(key) {
  const name = `${key}.png`;
  return {
    name,
    attachment: fileURLToPath(new URL(`../assets/banners/${name}`, import.meta.url)),
  };
}

/** Accepts a guild, a user or a URL. Returns a usable icon URL or undefined. */
export function iconFor(source, size = 128) {
  if (!source) return undefined;
  if (typeof source === 'string') return source;
  try {
    if (typeof source.iconURL === 'function') return source.iconURL({ size }) ?? undefined;
    if (typeof source.displayAvatarURL === 'function') return source.displayAvatarURL({ size }) ?? undefined;
  } catch {
    // Not a Discord object.
  }
  return undefined;
}

export function footerText(key) {
  if (PANEL_KEYS.has(key)) return `TNT • ${key}`;
  return `TNT — ${MOTTO}`;
}

/** Marker text the bot can find again after the message becomes a container. */
export function bannerMarker(key) {
  return `TNT • ${key}`;
}

/** True when the text already starts with an emoji. */
function startsWithEmoji(text) {
  return /^(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|[0-9#*]\uFE0F?\u20E3)/u.test(String(text).trim());
}

/** Emoji to put in front of a heading. */
export function titleEmojiFor(key = '') {
  const raw = String(key || '').toLowerCase();
  if (raw === 'staff-automod') return '🤖';
  if (raw === 'staff-ops') return '⚙️';
  if (raw.startsWith('staff')) return '🛠️';
  if (raw.startsWith('application') || raw.startsWith('app')) return '📝';
  if (raw.startsWith('review')) return '🔍';
  if (raw.startsWith('reject')) return '🚫';
  if (raw.startsWith('fail')) return '❌';
  if (raw.startsWith('cooldown')) return '⏳';
  if (raw.startsWith('roster')) return '🎖️';
  if (raw.startsWith('status')) return '📋';
  if (raw.startsWith('queue')) return '⏳';
  if (raw.startsWith('result')) return '🏆';
  if (raw.startsWith('ticket')) return '🎫';
  if (raw.startsWith('g_') || raw.startsWith('giveaway')) return '🎁';
  if (raw.startsWith('job') || raw.startsWith('plan')) return '🗂️';
  const bannerKey = bannerKeyFor(raw);
  return TITLE_EMOJI[raw] ?? TITLE_EMOJI[bannerKey] ?? '✨';
}

/** Heading line in the FireMC style: "## 🎉 Title". */
export function heading(emoji, text) {
  return `## ${emoji ? `${emoji} ` : ''}${text}`;
}

/**
 * Clean content card. Author, icon and thumbnail arguments are still accepted
 * for compatibility but are ignored so every embed keeps the same clean look.
 */
export function tntEmbed({ color = COLORS.dark, key, footer, timestamp = false, banner } = {}) {
  const embed = new EmbedBuilder().setColor(color);
  embed.setFooter({ text: footer ?? footerText(key) });
  if (timestamp) embed.setTimestamp();
  embed.__tntBanner = banner ?? bannerKeyFor(key);
  embed.__tntKey = key;
  return embed;
}

function galleryFor(bannerKey, panelKey) {
  const file = bannerFile(bannerKey);
  const item = new MediaGalleryItemBuilder()
    .setURL(`attachment://${file.name}`)
    .setDescription(bannerMarker(panelKey ?? bannerKey));
  return {
    file,
    gallery: new MediaGalleryBuilder().addItems(item),
  };
}

/** Removes old divider lines; the card uses real Discord separators now. */
function cleanDescription(text) {
  return String(text ?? '')
    .split('\n')
    .filter((line) => !/^\s*[─━—–-]{6,}\s*$/.test(line))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Turns one content embed into a Components V2 message payload: one dark
 * container with the heading on top, then the description, then the field
 * blocks, then the footer, then the buttons or dropdown menus.
 *
 * Options:
 * - content: text line above the heading (for mentions/pings)
 * - components: action rows shown at the bottom of the container
 * - allowedMentions: passed to Discord as usual
 * - flags: extra message flags (for example MessageFlags.Ephemeral)
 * - imageOnly: banner image only, no text (old verify panel look)
 */
export function tntPayload(embed, options = {}) {
  const bannerKey = embed?.__tntBanner;
  const panelKey = embed?.__tntKey ?? bannerKey;
  if (!bannerKey) {
    const legacy = { embeds: [embed] };
    if (options.content) legacy.content = options.content;
    if (options.components?.length) legacy.components = options.components;
    if (options.allowedMentions) legacy.allowedMentions = options.allowedMentions;
    return legacy;
  }

  const data = embed.toJSON();
  const container = new ContainerBuilder().setAccentColor(data.color ?? COLORS.dark);

  let used = 0;
  const pushText = (raw, prefix = '') => {
    if (raw === undefined || raw === null || raw === '') return;
    const body = String(raw);
    if (!body.trim()) return;
    if (used >= TEXT_LIMIT) return;
    const room = TEXT_LIMIT - used - prefix.length;
    if (room <= 0) return;
    const text = `${prefix}${body.slice(0, room)}`;
    used += text.length;
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(text));
  };

  let files;
  if (options.imageOnly) {
    const { file, gallery } = galleryFor(bannerKey, panelKey);
    files = [file];
    container.addMediaGalleryComponents(gallery);
  } else {
    if (options.content) pushText(options.content);
    if (data.title) {
      const title = String(data.title).trim();
      const emoji = startsWithEmoji(title) ? '' : titleEmojiFor(panelKey);
      pushText(emoji ? `${emoji} ${title}` : title, '## ');
    }
    if (data.description) pushText(cleanDescription(data.description));
    const fields = (data.fields ?? []).filter(
      (field) => String(field.name ?? '').trim() || String(field.value ?? '').trim(),
    );
    if (fields.length) {
      if (used > 0) {
        container.addSeparatorComponents(
          new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small),
        );
      }
      for (const field of fields) {
        const name = String(field.name ?? '').replace(/`/g, '').trim();
        const value = cleanDescription(field.value);
        const label = name ? `**${name}**` : '';
        pushText(label && value ? `${label}\n${value}` : label || value);
      }
    }
    if (data.footer?.text) {
      let footer = `-# ${data.footer.text}`;
      if (data.timestamp) {
        const seconds = Math.floor(new Date(data.timestamp).getTime() / 1000);
        if (Number.isFinite(seconds)) footer += ` • <t:${seconds}:f>`;
      }
      pushText(footer);
    }
  }

  if (options.dismiss) {
    const dismissRow = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('tnt:dismiss').setLabel('Dismiss').setEmoji('🗑️').setStyle(ButtonStyle.Secondary),
    );
    if (options.components?.length) {
      container.addActionRowComponents(...options.components, dismissRow);
    } else {
      container.addActionRowComponents(dismissRow);
    }
  } else if (options.components?.length) {
    container.addActionRowComponents(...options.components);
  }

  const payload = {
    flags: MessageFlags.IsComponentsV2 | (options.flags ?? 0),
    components: [container],
  };
  if (files) payload.files = files;
  if (options.allowedMentions) payload.allowedMentions = options.allowedMentions;
  return payload;
}

/** Banner image only, plus optional buttons. No text at all. */
export function tntImageOnly(key, components = [], accentColor = COLORS.red) {
  const { file, gallery } = galleryFor(bannerKeyFor(key), key);
  const container = new ContainerBuilder().setAccentColor(accentColor).addMediaGalleryComponents(gallery);
  if (components.length) container.addActionRowComponents(...components);
  return {
    flags: MessageFlags.IsComponentsV2,
    components: [container],
    files: [file],
  };
}

/** Small text-only card, used when a button message is replaced by a short note. */
export function tntNotice(text, options = {}) {
  const container = new ContainerBuilder()
    .setAccentColor(COLORS.dark)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(String(text ?? '').slice(0, TEXT_LIMIT)));
  if (options.components?.length) container.addActionRowComponents(...options.components);
  if (options.dismiss !== false) {
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('tnt:dismiss').setLabel('Dismiss').setEmoji('🗑️').setStyle(ButtonStyle.Secondary),
    );
    container.addActionRowComponents(row);
  }
  const payload = {
    flags: MessageFlags.IsComponentsV2 | (options.flags ?? 0),
    components: [container],
  };
  if (options.allowedMentions) payload.allowedMentions = options.allowedMentions;
  return payload;
}

/**
 * Rebuilds a container message without its button rows. Use it to remove
 * buttons from a Components V2 message after the action is done.
 */
export function stripActionRows(message) {
  const strip = (items = []) =>
    items
      .filter((item) => item?.type !== 1)
      .map((item) => (Array.isArray(item?.components) ? { ...item, components: strip(item.components) } : item));
  const raw = (message.components ?? []).map((item) =>
    typeof item.toJSON === 'function' ? item.toJSON() : item,
  );
  return {
    flags: MessageFlags.IsComponentsV2,
    components: strip(raw),
  };
}

/** True when a message is a Components V2 message. */
export function isV2Message(message) {
  return Boolean(message?.flags?.has?.(MessageFlags.IsComponentsV2));
}

/**
 * Updates a bot message with a Components V2 payload. Discord rejects the
 * legacy content/embeds fields on V2 messages, so an old embed message is
 * replaced by a new V2 message instead of being edited in place.
 */
export async function updatePanelMessage(message, payload, channel = message.channel) {
  if (isV2Message(message)) return message.edit(payload);
  const sent = await channel.send(payload);
  await message.delete().catch(() => {});
  return sent;
}

/** True when a JSON value holds a string that is exactly this marker. */
function hasExactString(value, marker) {
  if (typeof value === 'string') return value === marker;
  if (Array.isArray(value)) return value.some((item) => hasExactString(item, marker));
  if (value && typeof value === 'object') {
    return Object.values(value).some((item) => hasExactString(item, marker));
  }
  return false;
}

/** True when a bot message (old embed or new container) carries this marker. */
export function hasMarker(message, marker) {
  if (!message || !marker) return false;
  const oldEmbed = (message.embeds ?? []).some(
    (embed) => embed.footer?.text === marker || embed.footer?.text?.startsWith(`${marker} —`),
  );
  if (oldEmbed) return true;
  try {
    const raw = (message.components ?? []).map((item) =>
      typeof item.toJSON === 'function' ? item.toJSON() : item,
    );
    // Exact match only: "TNT • staff" must not match "TNT • staff-automod".
    return hasExactString(raw, marker);
  } catch {
    return false;
  }
}

/** Small dark "pill" label, like a tag: `LABEL` */
export function pill(text) {
  return `\`${String(text).toUpperCase()}\``;
}

/** Field block: bold name on one line, value below it. */
export function card(label, value, inline = false) {
  return { name: String(label ?? ''), value: String(value ?? '—').slice(0, 1024) || '—', inline };
}

/** Blockquote callout. Multi-line text becomes one quote block. */
export function quote(lines) {
  const text = Array.isArray(lines) ? lines.join('\n') : String(lines ?? '');
  return text
    .split('\n')
    .map((line) => (line ? `> ${line}` : '>'))
    .join('\n');
}

/** Emoji bullet list line. */
export function bullet(emoji, text) {
  return emoji ? `- ${emoji} ${text}` : `- ${text}`;
}

/** Short helper for user text inside a field value or description. */
export function short(text, limit = 1024) {
  const value = String(text ?? '').trim();
  return (value || '—').slice(0, limit);
}

/** Thin text line that renders small in Discord. */
export function note(text) {
  return `-# ${text}`;
}
