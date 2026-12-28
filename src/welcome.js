import { ActionRowBuilder, ButtonBuilder, ButtonStyle } from 'discord.js';
import { COLORS, MOTTO, bullet, tntEmbed, tntPayload } from './theme.js';

/** Finds a text channel by its exact name, for a link in the welcome card. */
function channelRef(guild, name, fallback) {
  const channel = guild.channels.cache.find(
    (item) => (item.type === 0 || item.type === 5) && item.name === name,
  );
  return channel ? `<#${channel.id}>` : fallback;
}

/** Builds the clean join card that is posted when a new member joins. */
export function buildJoinWelcome(member) {
  const guild = member.guild;
  const infoRef = channelRef(guild, '📘・team-information', '📘・team-information');
  const rulesRef = channelRef(guild, '📜・rules-and-requirements', '📜・rules-and-requirements');
  const verifyRef = channelRef(guild, '✅・verify-here', '✅・verify-here');
  const applyRef = channelRef(guild, '📝・apply-for-tnt', '📝・apply-for-tnt');
  const name = member.displayName ?? member.user?.username ?? 'friend';

  const embed = tntEmbed({ key: 'join', color: COLORS.green })
    .setTitle(`👋 Welcome to TNT, ${name}!`)
    .setDescription(
      [
        `> 🏆 **${MOTTO}**`,
        '',
        `> 🎉 Hello <@${member.id}>! You are member **#${guild.memberCount}** of **TNT**.`,
        '',
        '> ⚔️ We are the Minecraft team led by **Silent**. We play **PvP** and **economy** servers, including baltop.',
        '> 🧿 We win with **skill**, **good behaviour** and a **good personality**. No toxicity.',
        '',
        '## 🧭 Start Here',
        bullet('01', `Read ${infoRef}`),
        bullet('02', `Read ${rulesRef}`),
        bullet('03', `Verify in ${verifyRef}`),
        bullet('04', `Apply in ${applyRef}`),
      ].join('\n'),
    );

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('tnt:verify').setLabel('Verify').setEmoji('✅').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId('tnt:apply').setLabel('Apply for TNT').setEmoji('📝').setStyle(ButtonStyle.Primary),
  );

  return tntPayload(embed, {
    components: [row],
    allowedMentions: { users: [member.id], parse: [] },
  });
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
