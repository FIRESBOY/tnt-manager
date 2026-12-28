import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  MessageFlags,
  PermissionFlagsBits,
} from 'discord.js';
import { memberHasRole, slugify } from './utils.js';
import { TICKET_GRACE_MS, TICKET_IDLE_MS, lastHumanMessageAt } from './tickets.js';
import { hashPayload } from './panels.js';
import {
  COLORS,
  card,
  note as smallNote,
  quote,
  stripActionRows,
  tntEmbed,
  tntPayload,
} from './theme.js';

/**
 * Community recruitment for the public TNT server ("TNT ‖ T_T") only.
 * The official team server keeps its own recruitment system in recruitment.js.
 *
 * Flow:
 * 1. The panel in the ping-role channel has a "Join TNT" button.
 * 2. The button gives the TNT・Applicant role, which shows the REQUIREMENTS
 *    category (apply channel + results channel).
 * 3. "Apply for TNT" in the apply channel opens a private ticket at once.
 *    There are no forms. Staff talk with the applicant in the ticket.
 * 4. Accept / Reject buttons post the result in the results channel.
 */

export const COMMUNITY_GUILD_ID = '1513460272033955930';

const JOIN_CHANNEL_ID = '1583143083841687602';
const ROLE_APPLICANT = 'TNT・Applicant';
const ROLE_RECRUITER = 'TNT・Recruiter';
const ROLE_TRIAL = 'TNT・Trial';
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
const CATEGORY_REQUIREMENTS = 'REQUIREMENTS';
const CATEGORY_APPLICATIONS = 'APPLICATIONS';
const APPLY_CHANNEL_NAME = '📝┃apply-for-tnt';
const RESULTS_CHANNEL_NAME = '🏆┃results';
const TICKET_PREFIX = '🎫┃app-';
const MARKER = {
  join: 'TNT • community-join',
  apply: 'TNT • community-apply',
  results: 'TNT • community-results',
};

function ensureData(store) {
  if (!store.data.communityRecruitment) store.data.communityRecruitment = { tickets: {}, members: {} };
  const data = store.data.communityRecruitment;
  if (!data.tickets) data.tickets = {};
  if (!data.members) data.members = {};
  return data;
}

function isText(channel) {
  return Boolean(
    channel && (channel.type === ChannelType.GuildText || channel.type === ChannelType.GuildAnnouncement),
  );
}

function roleByName(guild, name) {
  return guild.roles.cache.find((role) => role.name === name) ?? null;
}

function staffRoleList(guild) {
  return [...guild.roles.cache.values()].filter((role) => STAFF_ROLES.includes(role.name));
}

function isStaff(interaction) {
  if (interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) return true;
  if (interaction.memberPermissions?.has(PermissionFlagsBits.ManageChannels)) return true;
  const guild = interaction.guild;
  return staffRoleList(guild).some((role) => memberHasRole(interaction.member, role.id));
}

function channelRef(guild, name) {
  const channel = guild.channels.cache.find((item) => isText(item) && item.name === name);
  return channel ? `<#${channel.id}>` : name;
}

function findApplyChannel(guild) {
  return (
    guild.channels.cache.find(
      (item) => isText(item) && item.name.includes('apply-for-tnt'),
    ) ?? null
  );
}

function findResultsChannel(guild) {
  const category = guild.channels.cache.find(
    (item) => item.type === ChannelType.GuildCategory && item.name === CATEGORY_REQUIREMENTS,
  );
  if (category) {
    const channel = guild.channels.cache.find(
      (item) => isText(item) && item.parentId === category.id && item.name.includes('results'),
    );
    if (channel) return channel;
  }
  return guild.channels.cache.find(
    (item) => isText(item) && item.name === RESULTS_CHANNEL_NAME,
  ) ?? null;
}

/* ------------------------------------------------------------------ */
/* Setup: roles, categories, channels and panels                       */
/* ------------------------------------------------------------------ */

async function ensureRole(guild, name, color) {
  const existing = roleByName(guild, name);
  if (existing) return existing;
  try {
    const role = await guild.roles.create({
      name,
      color,
      permissions: [],
      reason: 'TNT community recruitment setup',
    });
    console.log(`Community recruitment: created role ${role.name}.`);
    return role;
  } catch (error) {
    console.warn(`Community recruitment: could not create role ${name}: ${error.message}`);
    return null;
  }
}

function categoryOverwrites(guild, botId, staff, withApplicant) {
  const applicant = roleByName(guild, ROLE_APPLICANT);
  const list = [
    { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
    {
      id: botId,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.EmbedLinks,
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.ManageChannels,
        PermissionFlagsBits.AttachFiles,
        PermissionFlagsBits.ManageMessages,
      ],
    },
  ];
  if (withApplicant && applicant) {
    list.push({
      id: applicant.id,
      allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory],
    });
  }
  for (const role of staff) {
    list.push({
      id: role.id,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.EmbedLinks,
        PermissionFlagsBits.AttachFiles,
        PermissionFlagsBits.ManageMessages,
        PermissionFlagsBits.ManageChannels,
      ],
    });
  }
  return list;
}

async function ensureCategory(guild, name, botId, withApplicant) {
  const existing = guild.channels.cache.find(
    (channel) => channel.type === ChannelType.GuildCategory && channel.name === name,
  );
  if (existing) return existing;
  const staff = staffRoleList(guild);
  try {
    const category = await guild.channels.create({
      name,
      type: ChannelType.GuildCategory,
      permissionOverwrites: categoryOverwrites(guild, botId, staff, withApplicant),
      reason: 'TNT community recruitment setup',
    });
    console.log(`Community recruitment: created category ${name}.`);
    return category;
  } catch (error) {
    console.warn(`Community recruitment: could not create category ${name}: ${error.message}`);
    return null;
  }
}

function readonlyChannelOverwrites(guild, botId, staff) {
  const applicant = roleByName(guild, ROLE_APPLICANT);
  const list = [
    { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.SendMessages] },
    {
      id: botId,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.EmbedLinks,
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.ManageChannels,
        PermissionFlagsBits.AttachFiles,
        PermissionFlagsBits.ManageMessages,
      ],
    },
  ];
  if (applicant) {
    list.push({
      id: applicant.id,
      allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory],
      deny: [PermissionFlagsBits.SendMessages],
    });
  }
  for (const role of staff) {
    list.push({
      id: role.id,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.EmbedLinks,
        PermissionFlagsBits.AttachFiles,
        PermissionFlagsBits.ManageMessages,
      ],
    });
  }
  return list;
}

async function ensureTextChannel(guild, parent, name, topic, overwrites) {
  const existing = guild.channels.cache.find(
    (channel) => isText(channel) && channel.parentId === parent?.id && channel.name === name,
  );
  if (existing) return existing;
  try {
    const channel = await guild.channels.create({
      name,
      type: ChannelType.GuildText,
      parent: parent?.id,
      topic,
      permissionOverwrites: overwrites,
      reason: 'TNT community recruitment setup',
    });
    console.log(`Community recruitment: created channel #${channel.name}.`);
    return channel;
  } catch (error) {
    console.warn(`Community recruitment: could not create channel ${name}: ${error.message}`);
    return null;
  }
}

function ticketOverwrites(guild, botId, userId) {
  const list = [
    { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
    {
      id: userId,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.AttachFiles,
        PermissionFlagsBits.EmbedLinks,
        PermissionFlagsBits.AddReactions,
      ],
    },
    {
      id: botId,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.EmbedLinks,
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.ManageChannels,
        PermissionFlagsBits.AttachFiles,
        PermissionFlagsBits.ManageMessages,
        PermissionFlagsBits.AddReactions,
      ],
    },
  ];
  for (const role of staffRoleList(guild)) {
    list.push({
      id: role.id,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.EmbedLinks,
        PermissionFlagsBits.AttachFiles,
        PermissionFlagsBits.ManageMessages,
        PermissionFlagsBits.AddReactions,
      ],
    });
  }
  return list;
}

function joinPanelPayload(guild) {
  const applyRef = channelRef(guild, APPLY_CHANNEL_NAME);
  const resultsRef = channelRef(guild, RESULTS_CHANNEL_NAME);
  const embed = tntEmbed({ key: 'recruit', color: COLORS.gold, footer: MARKER.join })
    .setTitle('🔥 Join Team TNT')
    .setDescription(
      [
        '> 🧿 **TNT** is a competitive Minecraft team led by **Silent**. We play **PvP** and **economy** servers and we aim to dominate every server we play.',
        '',
        '> ⚔️ We play Crystal, Sword, Axe, Pot, Mace and Archer PvP, plus economy modes like baltop.',
        '',
        '## 📝 How To Join',
        '- 🔓 Press **Join TNT** below. You unlock the **REQUIREMENTS** category.',
        `- 📋 Read the requirements in ${applyRef}.`,
        '- 📝 Press **Apply for TNT** to open your private ticket. No forms. Staff talk with you there.',
        `- 🏆 Your result is posted in ${resultsRef}: **Accepted** or **Rejected**.`,
        '',
        '> 🧿 We look for **skill**, **good behaviour** and a **good personality**. No toxicity.',
        '',
        smallNote('Only serious applicants should apply. Press the button below to start.'),
      ].join('\n'),
    )
    .addFields(
      card('📢 Recruitment', '**Open**', true),
      card('⚔️ Focus', '**PvP • Economy**', true),
      card('🏆 Result', '**Accepted / Rejected**', true),
    );
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('join:access')
      .setLabel('Join TNT')
      .setEmoji('🔥')
      .setStyle(ButtonStyle.Primary),
  );
  return tntPayload(embed, { components: [row] });
}

function applyPanelPayload(guild) {
  const resultsRef = channelRef(guild, RESULTS_CHANNEL_NAME);
  const embed = tntEmbed({ key: 'apply', color: COLORS.blue, footer: MARKER.apply })
    .setTitle('📝 TNT Recruitment — Requirements')
    .setDescription(
      [
        '> 📋 Read these requirements before you apply. Press **Apply for TNT** when you are ready.',
        '',
        '## ✅ Requirements',
        '- 🎮 Own a Minecraft account (Java or Bedrock).',
        '- ⚔️ Play at least one PvP mode or economy mode (for example baltop).',
        '- 🧿 Show **good behaviour** and a **good personality**. No toxicity.',
        '- 🗓️ Be available when a recruiter asks to test you.',
        '- ⚖️ Play fair: no cheats, hacks or unfair advantages.',
        '- 💬 Speak English or communicate clearly with staff.',
        '',
        '## 🛡️ How It Works',
        '`01`  Press **Apply for TNT**. A private ticket opens right away. No questions.',
        '`02`  A recruiter talks with you in your ticket and asks what they need.',
        '`03`  Staff review your application.',
        `\`04\`  The result is posted in ${resultsRef}: **Accepted** or **Rejected**.`,
        '',
        '> ⏳ A ticket with no messages for 24 hours closes automatically.',
        '',
        smallNote('Only serious applicants should apply. Press the button below to open your ticket.'),
      ].join('\n'),
    )
    .addFields(
      card('📢 Recruitment', '**Open**', true),
      card('⏳ Cooldown', '**None**', true),
      card('🎫 Ticket', '**Opens at once**', true),
    );
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('join:apply')
      .setLabel('Apply for TNT')
      .setEmoji('📝')
      .setStyle(ButtonStyle.Primary),
  );
  return tntPayload(embed, { components: [row] });
}

function resultsPanelPayload() {
  const embed = tntEmbed({ key: 'results', color: COLORS.gold, footer: MARKER.results })
    .setTitle('🏆 TNT Recruitment Results')
    .setDescription(
      [
        '> 🏆 Every accepted or rejected applicant is posted here by staff.',
        '',
        '## 📌 How To Read Results',
        '`ACCEPTED`  Welcome to TNT! You get the **TNT・Trial** role.',
        '`REJECTED`  Your application was not accepted this time. You can apply again.',
        '',
        '## 🛡️ Good To Know',
        '> 💬 Staff talk with each applicant in a private ticket before they decide.',
        '> ⏳ Tickets with no messages for 24 hours close automatically.',
        '',
        smallNote('Staff post each result here from the application ticket.'),
      ].join('\n'),
    );
  return tntPayload(embed, { allowedMentions: { parse: [] } });
}

function messageHasMarker(message, marker) {
  try {
    const raw = (message.components ?? []).map((item) =>
      typeof item.toJSON === 'function' ? item.toJSON() : item,
    );
    return JSON.stringify(raw).includes(marker);
  } catch {
    return false;
  }
}

async function syncCommunityPanel(client, store, guild, key, channel, payload, marker) {
  if (!channel) return;
  if (!store.data.panels) store.data.panels = {};
  const recordKey = `${guild.id}:community-${key}`;
  const hash = hashPayload(payload);
  const record = store.data.panels[recordKey] || null;
  const body = { ...payload, allowedMentions: { parse: [] } };
  try {
    let old = null;
    if (record?.messageId && (!record.channelId || record.channelId === channel.id)) {
      const saved = await channel.messages.fetch(record.messageId).catch(() => null);
      if (saved && saved.author?.id === client.user.id && messageHasMarker(saved, marker)) old = saved;
    }
    if (!old) {
      const recent = await channel.messages.fetch({ limit: 50 }).catch(() => null);
      if (recent) {
        old =
          [...recent.values()]
            .filter((msg) => msg.author.id === client.user.id && messageHasMarker(msg, marker))
            .sort((a, b) => b.createdTimestamp - a.createdTimestamp)[0] ?? null;
      }
    }
    if (old) {
      const unchanged =
        Boolean(record) && record.messageId === old.id && record.channelId === channel.id && record.hash === hash;
      if (!unchanged) {
        try {
          await old.edit(body);
        } catch {
          const sent = await channel.send(body);
          await old.delete().catch(() => {});
          old = sent;
        }
      }
      store.data.panels[recordKey] = { channelId: channel.id, messageId: old.id, hash };
      store.save();
      return;
    }
    const sent = await channel.send(body);
    store.data.panels[recordKey] = { channelId: channel.id, messageId: sent.id, hash };
    store.save();
    console.log(`Community recruitment: posted the ${key} panel in #${channel.name}.`);
  } catch (error) {
    console.warn(`Community recruitment: could not post the ${key} panel: ${error.message}`);
  }
}

/** Removes the old panel when a panel was moved to another channel. */
async function removeMovedPanel(client, store, guild, key, newChannel, marker) {
  const recordKey = `${guild.id}:community-${key}`;
  const record = store.data.panels?.[recordKey];
  if (!record?.messageId || !record.channelId) return;
  if (newChannel && record.channelId === newChannel.id) return;
  const oldChannel = guild.channels.cache.get(record.channelId) ?? null;
  if (!oldChannel) return;
  const old = await oldChannel.messages.fetch(record.messageId).catch(() => null);
  if (old && old.author?.id === client.user.id && messageHasMarker(old, marker)) {
    await old.delete().catch(() => {});
    console.log(`Community recruitment: removed the old ${key} panel from #${oldChannel.name}.`);
  }
}

export async function setupCommunityRecruitment(client, store) {
  const guild = client.guilds.cache.get(COMMUNITY_GUILD_ID);
  if (!guild) return;
  ensureData(store);
  const botId = client.user.id;
  await ensureRole(guild, ROLE_APPLICANT, COLORS.blue);
  await ensureRole(guild, ROLE_RECRUITER, COLORS.purple);
  await ensureRole(guild, ROLE_TRIAL, COLORS.gold);
  const staff = staffRoleList(guild);
  const requirements = await ensureCategory(guild, CATEGORY_REQUIREMENTS, botId, true);
  await ensureCategory(guild, CATEGORY_APPLICATIONS, botId, false);
  const applyChannel = requirements
    ? await ensureTextChannel(
        guild,
        requirements,
        APPLY_CHANNEL_NAME,
        'Read the TNT requirements, then press Apply for TNT to open a private ticket. No forms.',
        readonlyChannelOverwrites(guild, botId, staff),
      )
    : findApplyChannel(guild);
  const resultsChannel = requirements
    ? await ensureTextChannel(
        guild,
        requirements,
        RESULTS_CHANNEL_NAME,
        'Accepted and rejected TNT applicants are posted here.',
        readonlyChannelOverwrites(guild, botId, staff),
      )
    : findResultsChannel(guild);
  const joinChannel =
    guild.channels.cache.get(JOIN_CHANNEL_ID) ??
    guild.channels.cache.find((channel) => isText(channel) && channel.name.includes('join-tnt')) ??
    null;
  await removeMovedPanel(client, store, guild, 'join', joinChannel, MARKER.join);
  await syncCommunityPanel(client, store, guild, 'join', joinChannel, joinPanelPayload(guild), MARKER.join);
  await syncCommunityPanel(client, store, guild, 'apply', applyChannel, applyPanelPayload(guild), MARKER.apply);
  await syncCommunityPanel(client, store, guild, 'results', resultsChannel, resultsPanelPayload(), MARKER.results);
}

/* ------------------------------------------------------------------ */
/* Ticket actions                                                      */
/* ------------------------------------------------------------------ */

function uniqueTicketName(guild, username) {
  const base = `${TICKET_PREFIX}${slugify(username) || 'applicant'}`.slice(0, 90).replace(/-$/, '');
  let name = base;
  let counter = 2;
  while (guild.channels.cache.some((channel) => channel.name === name)) {
    name = `${base}-${counter}`;
    counter += 1;
  }
  return name;
}

function decisionRow(channelId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`join:accept:${channelId}`)
      .setLabel('Accept')
      .setEmoji('✅')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`join:reject:${channelId}`)
      .setLabel('Reject')
      .setEmoji('❌')
      .setStyle(ButtonStyle.Danger),
  );
}

function ticketEmbed(guild, userId) {
  const resultsRef = channelRef(guild, RESULTS_CHANNEL_NAME);
  const embed = tntEmbed({ key: 'community-ticket', color: COLORS.blue })
    .setTitle('🎫 TNT Application Ticket')
    .setDescription(
      [
        `> 👋 Hello <@${userId}>. Your TNT application ticket is open.`,
        '',
        '## 📝 What Happens Here',
        '`01`  A recruiter talks with you here and asks what they need. No forms.',
        '`02`  Be ready to say your Minecraft IGN, your game modes and when you can play.',
        `\`03\`  The final result is posted in ${resultsRef}: **Accepted** or **Rejected**.`,
        '',
        smallNote('Only TNT staff can press the buttons below. A ticket with no messages for 24 hours closes automatically.'),
      ].join('\n'),
    )
    .addFields(
      card('👤 Applicant', `<@${userId}>`, true),
      card('📌 Status', '**Under Review**', true),
      card('🕒 Opened', `<t:${Math.floor(Date.now() / 1000)}:R>`, true),
    );
  return embed;
}

function decisionEmbed(guild, userId, staffUser, accepted) {
  const applyRef = channelRef(guild, APPLY_CHANNEL_NAME);
  const embed = tntEmbed({ key: 'result', color: accepted ? COLORS.green : COLORS.red })
    .setTitle(accepted ? '✅ Application Accepted' : '❌ Application Rejected')
    .setDescription(
      accepted
        ? [
            quote(`<@${userId}> was accepted into **TNT** by <@${staffUser.id}>.`),
            '',
            '**Welcome to TNT!** You get the `TNT・Trial` role.',
            '',
            smallNote(`Decided <t:${Math.floor(Date.now() / 1000)}:R>.`),
          ].join('\n')
        : [
            quote(`<@${userId}>'s application was rejected by <@${staffUser.id}>.`),
            '',
            `You can apply again in ${applyRef}.`,
            '',
            smallNote(`Decided <t:${Math.floor(Date.now() / 1000)}:R>.`),
          ].join('\n'),
    )
    .addFields(
      card('👤 Applicant', `<@${userId}>`, true),
      card('📌 Result', accepted ? '**Accepted**' : '**Rejected**', true),
      card('🛡️ Decided by', `<@${staffUser.id}>`, true),
    );
  return embed;
}

async function say(interaction, content) {
  const payload = { content, allowedMentions: { parse: [] } };
  if (interaction.deferred || interaction.replied) {
    await interaction.editReply(payload).catch(() => {});
  } else {
    await interaction.reply({ ...payload, flags: MessageFlags.Ephemeral }).catch(() => {});
  }
}

async function giveAccess(interaction, guild, store) {
  const data = ensureData(store);
  let role = roleByName(guild, ROLE_APPLICANT);
  if (!role) role = await ensureRole(guild, ROLE_APPLICANT, COLORS.blue);
  if (!role) {
    await say(interaction, '⚠️ The TNT・Applicant role is missing. Please tell staff.');
    return;
  }
  let ok = true;
  try {
    const member = (await guild.members.fetch(interaction.user.id).catch(() => null)) ?? interaction.member;
    if (member && !member.roles.cache.has(role.id)) {
      await member.roles.add(role, 'Unlocked the TNT REQUIREMENTS category');
    }
  } catch (error) {
    ok = false;
    console.error('Community access failed:', error.message);
  }
  if (ok && !data.members[interaction.user.id]) {
    data.members[interaction.user.id] = { joinedAt: Date.now() };
    store.save();
  }
  const applyChannel = findApplyChannel(guild);
  await say(
    interaction,
    ok
      ? `✅ You can now see the **REQUIREMENTS** category.${applyChannel ? ` Go to <#${applyChannel.id}> and press **Apply for TNT**.` : ' Open it in the server and press **Apply for TNT**.'}`
      : '⚠️ I could not give you access. Please tell staff.',
  );
}

async function openTicket(interaction, guild, store, client) {
  const data = ensureData(store);
  const existing = Object.entries(data.tickets).find(
    ([, ticket]) => ticket && ticket.guildId === guild.id && ticket.userId === interaction.user.id,
  );
  if (existing) {
    await say(interaction, `📄 You already have an open application: <#${existing[0]}>.`);
    return;
  }
  const category = guild.channels.cache.find(
    (channel) => channel.type === ChannelType.GuildCategory && channel.name === CATEGORY_APPLICATIONS,
  );
  if (!category) {
    await say(interaction, '⚠️ The APPLICATIONS category is missing. Please tell staff.');
    return;
  }
  let channel;
  try {
    channel = await guild.channels.create({
      name: uniqueTicketName(guild, interaction.user.username),
      type: ChannelType.GuildText,
      parent: category.id,
      permissionOverwrites: ticketOverwrites(guild, client.user.id, interaction.user.id),
      topic: `TNT application · ${interaction.user.tag} (${interaction.user.id})`,
      reason: `TNT application ticket for ${interaction.user.tag}`,
    });
  } catch (error) {
    console.error('Community ticket create failed:', error.message);
    await say(interaction, `⚠️ I could not open your ticket: ${error.message}`);
    return;
  }
  const recruiter = roleByName(guild, ROLE_RECRUITER);
  const embed = ticketEmbed(guild, interaction.user.id);
  let message = null;
  try {
    message = await channel.send(
      tntPayload(embed, {
        content: `<@${interaction.user.id}>${recruiter ? ` ${recruiter}` : ''}`,
        components: [decisionRow(channel.id)],
        allowedMentions: { users: [interaction.user.id], roles: recruiter ? [recruiter.id] : [] },
      }),
    );
  } catch (error) {
    console.error('Community ticket panel failed:', error.message);
  }
  data.tickets[channel.id] = {
    guildId: guild.id,
    userId: interaction.user.id,
    openedAt: Date.now(),
    messageId: message?.id ?? null,
  };
  store.save();
  await interaction.user
    .send({
      content: `🎫 Your TNT application ticket is open: <#${channel.id}>\nOpen this channel in the server to talk with staff.`,
      allowedMentions: { parse: [] },
    })
    .catch(() => {});
  await say(interaction, `✅ Your ticket is open: <#${channel.id}>`);
}

async function decide(interaction, guild, store, client, accepted) {
  const channelId = interaction.customId.split(':')[2];
  const data = ensureData(store);
  const ticket = data.tickets[channelId];
  if (!ticket || ticket.guildId !== guild.id) {
    await say(interaction, 'This ticket is already closed.');
    return;
  }
  if (!isStaff(interaction)) {
    await say(interaction, 'Only TNT staff can make this decision.');
    return;
  }
  const userId = ticket.userId;
  if (accepted) {
    let trial = roleByName(guild, ROLE_TRIAL);
    if (!trial) trial = await ensureRole(guild, ROLE_TRIAL, COLORS.gold);
    try {
      const member = await guild.members.fetch(userId);
      if (trial && !member.roles.cache.has(trial.id)) {
        await member.roles.add(trial, 'Accepted into TNT (community recruitment)');
      }
      const applicant = roleByName(guild, ROLE_APPLICANT);
      if (applicant && member.roles.cache.has(applicant.id)) {
        await member.roles.remove(applicant, 'Accepted into TNT (community recruitment)');
      }
    } catch (error) {
      console.warn('Community accept role update failed:', error.message);
    }
  }
  delete data.tickets[channelId];
  store.save();

  const embed = decisionEmbed(guild, userId, interaction.user, accepted);
  const resultsChannel = findResultsChannel(guild);
  if (resultsChannel) {
    await resultsChannel
      .send(
        tntPayload(embed, {
          content: `<@${userId}>`,
          allowedMentions: { users: [userId] },
        }),
      )
      .catch((error) => console.error('Community result post failed:', error.message));
  }
  const ticketChannel = guild.channels.cache.get(channelId) ?? null;
  if (ticketChannel) {
    if (ticket.messageId) {
      const panel = await ticketChannel.messages.fetch(ticket.messageId).catch(() => null);
      if (panel) await panel.edit(stripActionRows(panel)).catch(() => {});
    }
    await ticketChannel
      .send(
        tntPayload(embed, {
          content: `<@${userId}>`,
          allowedMentions: { users: [userId] },
        }),
      )
      .catch(() => {});
    await ticketChannel
      .send({ content: '🔒 This ticket closes in 20 seconds.', allowedMentions: { parse: [] } })
      .catch(() => {});
  }
  await client.users
    .fetch(userId)
    .then((user) => user.send(tntPayload(embed)))
    .catch(() => {});
  await say(
    interaction,
    accepted
      ? `✅ <@${userId}> was accepted. The result is posted.`
      : `❌ <@${userId}> was rejected. The result is posted.`,
  );
  if (ticketChannel) {
    setTimeout(() => {
      ticketChannel.delete('TNT application decided').catch(() => {});
    }, 20_000);
  }
}

/** Handles buttons with customId starting with "join:". Community server only. */
export async function handleJoinButton(interaction, store, client) {
  const guild = interaction.guild;
  if (!guild || guild.id !== COMMUNITY_GUILD_ID) {
    await interaction
      .reply({ content: 'This only works in the TNT server.', flags: MessageFlags.Ephemeral })
      .catch(() => {});
    return;
  }
  const verb = interaction.customId.split(':')[1];
  await interaction.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});
  try {
    if (verb === 'access') {
      await giveAccess(interaction, guild, store);
      return;
    }
    if (verb === 'apply') {
      await openTicket(interaction, guild, store, client);
      return;
    }
    if (verb === 'accept' || verb === 'reject') {
      await decide(interaction, guild, store, client, verb === 'accept');
      return;
    }
    await say(interaction, 'Unknown action.');
  } catch (error) {
    console.error('Community recruitment button failed:', error);
    await say(interaction, `⚠️ Something went wrong: ${error.message}`);
  }
}

/**
 * Warns and deletes community application tickets that had no messages
 * for 24 hours. The user can apply again after the ticket is closed.
 */
export async function processCommunityTickets(client, store) {
  const data = ensureData(store);
  const now = Date.now();
  let changed = false;
  for (const [channelId, ticket] of Object.entries(data.tickets)) {
    if (!ticket || !ticket.guildId) {
      delete data.tickets[channelId];
      changed = true;
      continue;
    }
    const guild = client.guilds.cache.get(ticket.guildId);
    if (!guild) continue;
    const channel =
      guild.channels.cache.get(channelId) ??
      (await guild.channels.fetch(channelId).catch(() => null));
    if (!channel) {
      delete data.tickets[channelId];
      changed = true;
      continue;
    }
    const last = await lastHumanMessageAt(channel, client, ticket.openedAt ?? now);
    if (now - last < TICKET_IDLE_MS) {
      if (ticket.warnedAt) {
        delete ticket.warnedAt;
        changed = true;
      }
      continue;
    }
    if (!ticket.warnedAt) {
      ticket.warnedAt = now;
      changed = true;
      await channel
        .send({
          content: `⏰ <@${ticket.userId}> this application ticket had no messages for 24 hours. It will be deleted in 1 hour. Send a message here to keep it open.`,
          allowedMentions: { users: [ticket.userId] },
        })
        .catch(() => {});
      continue;
    }
    if (now - ticket.warnedAt < TICKET_GRACE_MS) continue;
    delete data.tickets[channelId];
    changed = true;
    await channel
      .delete('TNT application ticket auto-deleted after 24 hours of no activity')
      .catch((error) => console.warn('Could not auto-delete community ticket:', error.message));
    const applyRef = channelRef(guild, APPLY_CHANNEL_NAME);
    await client.users
      .fetch(ticket.userId)
      .then((user) =>
        user.send({
          content: `⏰ Your TNT application ticket closed after 24 hours with no messages. You can apply again in ${applyRef}.`,
          allowedMentions: { parse: [] },
        }),
      )
      .catch(() => {});
  }
  if (changed) store.save();
}

export function startCommunityRecruitment(client, store) {
  ensureData(store);
  setupCommunityRecruitment(client, store)
    .then(() => console.log('Community recruitment: roles, REQUIREMENTS category, apply channel, results channel and panels are ready.'))
    .catch((error) => console.warn('Community recruitment setup failed:', error.message));
  const tick = () =>
    processCommunityTickets(client, store).catch((error) =>
      console.error('Community ticket cleanup failed:', error.message),
    );
  setInterval(tick, 5 * 60_000);
  setTimeout(tick, 25_000);
}
