import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  SectionBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  TextDisplayBuilder,
  ThumbnailBuilder,
} from 'discord.js';
import { COLORS, MOTTO, bannerFile, bannerMarker, pill } from './theme.js';

/** Finds a text channel by its exact name, for a link in the welcome card. */
function channelRef(guild, name, fallback) {
  const channel = guild.channels.cache.find(
    (item) => (item.type === 0 || item.type === 5) && item.name === name,
  );
  return channel ? `<#${channel.id}>` : fallback;
}

/** Builds the beautiful join card that is posted when a new member joins. */
export function buildJoinWelcome(member) {
  const guild = member.guild;
  const infoRef = channelRef(guild, '⌁・team-information', '#team-information');
  const rulesRef = channelRef(guild, '⌁・rules-and-requirements', '#rules-and-requirements');
  const verifyRef = channelRef(guild, '⌁・verify-here', '#verify-here');
  const applyRef = channelRef(guild, '⌁・apply-for-tnt', '#apply-for-tnt');
  const name = member.displayName ?? member.user?.username ?? 'friend';
  const avatar =
    typeof member.displayAvatarURL === 'function' ? member.displayAvatarURL({ size: 256 }) : null;
  const file = bannerFile('join');

  const container = new ContainerBuilder().setAccentColor(COLORS.green);
  container.addMediaGalleryComponents(
    new MediaGalleryBuilder().addItems(
      new MediaGalleryItemBuilder()
        .setURL(`attachment://${file.name}`)
        .setDescription(bannerMarker('join')),
    ),
  );

  const heading = `## Welcome to TNT, ${name}!`;
  if (avatar) {
    container.addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(heading))
        .setThumbnailAccessory(new ThumbnailBuilder().setURL(avatar)),
    );
  } else {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(heading));
  }

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      [
        `> **${MOTTO}**`,
        '',
        `Hello <@${member.id}>! You are member **#${guild.memberCount}** of **TNT**.`,
        '',
        'We are the Minecraft team led by **Silent**. We play **PvP** and **economy** servers, including baltop.',
        'We win with **skill**, **good behaviour** and a **good personality**. No toxicity.',
      ].join('\n'),
    ),
  );

  container.addSeparatorComponents(
    new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small),
  );

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      [
        '**✦ Start here**',
        `${pill('01')}  Read ${infoRef}`,
        `${pill('02')}  Read ${rulesRef}`,
        `${pill('03')}  Verify in ${verifyRef}`,
        `${pill('04')}  Apply in ${applyRef}`,
      ].join('\n'),
    ),
  );

  container.addActionRowComponents(
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('tnt:verify').setLabel('Verify').setEmoji('✅').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId('tnt:apply').setLabel('Apply for TNT').setEmoji('📝').setStyle(ButtonStyle.Primary),
    ),
  );

  return {
    flags: MessageFlags.IsComponentsV2,
    components: [container],
    files: [file],
    allowedMentions: { users: [member.id], parse: [] },
  };
}

/** Posts the join card in the guild's welcome channel. */
export async function sendJoinWelcome(member, store) {
  try {
    const settings = store?.data?.settings || {};
    if (settings.welcomeEnabled === false) return null;
    const guild = member.guild;
    const channel =
      (settings.welcomeChannelId ? guild.channels.cache.get(settings.welcomeChannelId) : null) ??
      guild.channels.cache.find(
        (item) =>
          (item.type === 0 || item.type === 5) &&
          item.name.includes('welcome') &&
          !item.name.startsWith('app-'),
      );
    if (!channel) {
      console.warn(`Member welcome skipped: no welcome channel in ${guild.name}.`);
      return null;
    }
    return await channel.send(buildJoinWelcome(member));
  } catch (error) {
    console.warn('Member welcome failed:', error.message);
    return null;
  }
}
