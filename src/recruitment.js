import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  MessageFlags,
  ModalBuilder,
  PermissionFlagsBits,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import { memberHasRole, slugify } from './utils.js';
import { TICKET_GRACE_MS, TICKET_IDLE_MS, lastHumanMessageAt } from './tickets.js';
import { getVerification, verificationRole } from './roles.js';
import { COMMUNITY_GUILD_ID } from './community.js';
import {
  COLORS,
  card,
  hasMarker,
  iconFor,
  note as smallNote,
  pill,
  quote,
  short,
  stripActionRows,
  tntEmbed,
  tntPayload,
  updatePanelMessage,
} from './theme.js';

/**
 * TNT recruitment system: verification, applications, tryout results and the
 * 7-day reapplication cooldown. Works with buttons and modals only.
 */

const ROLE = {
  applicant: 'TNT・Applicant',
  testing: 'TNT・Testing',
  cooldown: 'TNT・Cooldown',
  trial: 'TNT・Trial',
  cooldownDays: 7,
};

const STAFF_ROLES = [
  'TNT・Founder',
  'TNT・Leader',
  'TNT・Co-Leader',
  'TNT・Administrator',
  'TNT・Manager',
  'TNT・Moderator',
  'TNT・Recruiter',
  'TNT・Tester',
];

const ACTIVE_STATUSES = ['pending_review', 'more_info', 'approved_for_tryout', 'pending_result'];
const STATUS_LABEL = {
  pending_review: 'Pending Review',
  more_info: 'More Information Required',
  approved_for_tryout: 'Approved for Tryout',
  pending_result: 'Tryout Pending',
  passed: 'Accepted',
  rejected: 'Application Rejected',
  failed: 'Tryout Not Passed',
  expired: 'Expired',
};
const STATUS_COLOR = {
  pending_review: 0x95a5a6,
  more_info: 0xe67e22,
  approved_for_tryout: 0x3498db,
  pending_result: 0xe67e22,
  passed: 0x2ecc71,
  rejected: 0xb22222,
  failed: 0xb22222,
  expired: 0x95a5a6,
};
const DAY = 24 * 60 * 60 * 1000;
const pendingAnswers = new Map();

function ensure(store) {
  if (!store.data.recruitment) store.data.recruitment = { applications: {}, cooldowns: {} };
  if (!store.data.recruitment.applications) store.data.recruitment.applications = {};
  if (!store.data.recruitment.cooldowns) store.data.recruitment.cooldowns = {};
  return store.data.recruitment;
}

function roleByName(guild, name) {
  return guild.roles.cache.find((role) => role.name === name) ?? null;
}

function isStaff(interaction) {
  if (interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) return true;
  const guild = interaction.guild;
  return STAFF_ROLES.some((name) => {
    const role = roleByName(guild, name);
    return role && memberHasRole(interaction.member, role.id);
  });
}

function findTextChannel(guild, part) {
  return (
    guild.channels.cache.find(
      (channel) =>
        (channel.type === ChannelType.GuildText || channel.type === ChannelType.GuildAnnouncement) &&
        channel.name.includes(part) &&
        !channel.name.startsWith('app-'),
    ) ?? null
  );
}

function formatDate(ms) {
  return `<t:${Math.floor(ms / 1000)}:F> (<t:${Math.floor(ms / 1000)}:R>)`;
}

async function sendTo(guild, channelPart, payload) {
  const channel = findTextChannel(guild, channelPart);
  if (!channel) return null;
  try {
    return await channel.send({ allowedMentions: { parse: [] }, ...payload });
  } catch (error) {
    console.error(`Could not post to ${channelPart}:`, error.message);
    return null;
  }
}

async function addRole(guild, userId, roleName, reason) {
  const role = roleByName(guild, roleName);
  if (!role) return false;
  try {
    const member = await guild.members.fetch(userId);
    if (!member.roles.cache.has(role.id)) await member.roles.add(role, reason);
    return true;
  } catch (error) {
    console.error(`Could not add role ${roleName} to ${userId}:`, error.message);
    return false;
  }
}

async function removeRole(guild, userId, roleName, reason) {
  const role = roleByName(guild, roleName);
  if (!role) return false;
  try {
    const member = await guild.members.fetch(userId);
    if (member.roles.cache.has(role.id)) await member.roles.remove(role, reason);
    return true;
  } catch (error) {
    console.error(`Could not remove role ${roleName} from ${userId}:`, error.message);
    return false;
  }
}

async function dmUser(client, userId, payload) {
  try {
    const user = await client.users.fetch(userId);
    await user.send(payload);
  } catch {
    // DMs closed. The ticket channel still has the result.
  }
}

export function cooldownFor(store, guildId, userId) {
  const { cooldowns } = ensure(store);
  return cooldowns[`${guildId}:${userId}`] ?? null;
}

function activeApplication(store, guildId, userId) {
  const { applications } = ensure(store);
  return (
    Object.values(applications).find(
      (app) => app.guildId === guildId && app.userId === userId && ACTIVE_STATUSES.includes(app.status),
    ) ?? null
  );
}

function statusEmbed(app, note, guild) {
  const embed = tntEmbed({
    color: STATUS_COLOR[app.status] ?? COLORS.gray,
    key: `status ${app.id}`,
  })
    .setDescription(
      [`${pill('application')}  **Application Status**`, note ? '' : null, note ? quote(note) : null]
        .filter((line) => line !== null)
        .join('\n'),
    )
    .addFields(
      card('Applicant', `<@${app.userId}>\n${short(app.discordName || 'unknown', 200)}`, true),
      card('Minecraft IGN', `**${short(app.ign, 200)}**`, true),
      card('Status', `**${STATUS_LABEL[app.status] ?? app.status}**`, true),
    );
  return embed;
}

async function updateRoster(guild, store) {
  const channel = findTextChannel(guild, 'team-roster');
  if (!channel) return;
  const { applications } = ensure(store);
  const members = Object.values(applications)
    .filter((app) => app.guildId === guild.id && app.status === 'passed')
    .sort((a, b) => (a.decidedAt || '').localeCompare(b.decidedAt || ''));
  const embed = tntEmbed({
    color: COLORS.gold,
    author: `${guild.name} • OFFICIAL TEAM`,
    authorIcon: iconFor(guild, 128),
    thumbnail: iconFor(guild, 256),
    key: 'roster list',
    footer: 'TNT • official roster',
  })
    .setTitle('Team Roster')
    .setDescription(
      members.length
        ? [
            quote('Official members of **TNT**. New members are added automatically.'),
            '',
            '### Members',
            members
              .map(
                (app, index) =>
                  `**${String(index + 1).padStart(2, '0')}** · <@${app.userId}> — IGN **${short(app.ign, 100)}** — \`TNT・Trial\``,
              )
              .join('\n'),
            '',
            smallNote(`${members.length} official member${members.length === 1 ? '' : 's'} so far.`),
          ].join('\n')
        : quote('No official members yet. Passed applicants appear here automatically.'),
    );
  try {
    const messages = await channel.messages.fetch({ limit: 30 });
    const old = messages.find(
      (msg) => msg.author.id === guild.client.user.id && hasMarker(msg, 'TNT • official roster'),
    );
    const payload = tntPayload(embed, { allowedMentions: { parse: [] } });
    if (old) {
      await updatePanelMessage(old, payload, channel);
    } else {
      await channel.send(payload);
    }
  } catch (error) {
    console.error('Could not update roster:', error.message);
  }
}

function reviewRow(appId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`tnt:app:approve:${appId}`).setLabel('Approve for Tryout').setEmoji('✅').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`tnt:app:moreinfo:${appId}`).setLabel('More Info').setEmoji('❓').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`tnt:app:reject:${appId}`).setLabel('Reject').setEmoji('❌').setStyle(ButtonStyle.Danger),
  );
}

function resultRow(appId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`tnt:app:pass:${appId}`).setLabel('Pass Tryout').setEmoji('🏆').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`tnt:app:pending:${appId}`).setLabel('Pending').setEmoji('⏳').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`tnt:app:fail:${appId}`).setLabel('Fail Tryout').setEmoji('❌').setStyle(ButtonStyle.Danger),
  );
}

function applyModal1() {
  return new ModalBuilder()
    .setCustomId('tnt:apply1')
    .setTitle('TNT Application — Part 1 of 2')
    .addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('ign').setLabel('Minecraft username (IGN)').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(32),
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('discordName').setLabel('Discord username').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(60),
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('edition')
          .setLabel('Java or Bedrock player?')
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setPlaceholder('Java / Bedrock / Both')
          .setMaxLength(20),
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('pvpModes')
          .setLabel('Which modes can you play?')
          .setStyle(TextInputStyle.Paragraph)
          .setPlaceholder('PvP (crystal, sword...) and/or economy (baltop, grinding)')
          .setRequired(true)
          .setMaxLength(300),
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('experience')
          .setLabel('How experienced are you?')
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setPlaceholder('Example: 2 years, crystal + sword')
          .setMaxLength(100),
      ),
    );
}

function applyModal2() {
  return new ModalBuilder()
    .setCustomId('tnt:apply2')
    .setTitle('TNT Application — Part 2 of 2')
    .addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('region').setLabel('Preferred region').setStyle(TextInputStyle.Short).setRequired(true).setPlaceholder('EU / NA / AS / ...').setMaxLength(30),
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('ping').setLabel('Average ping').setStyle(TextInputStyle.Short).setRequired(true).setPlaceholder('Example: 80 ms').setMaxLength(20),
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('reason').setLabel('Why do you want to join TNT?').setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(500),
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('available').setLabel('Are you available for a tryout?').setStyle(TextInputStyle.Short).setRequired(true).setPlaceholder('Days and times you can play').setMaxLength(100),
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('agree')
          .setLabel('Agree to TNT rules and staff decisions?')
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setPlaceholder('Type YES to agree')
          .setMaxLength(10),
      ),
    );
}

function rejectModal(appId) {
  return new ModalBuilder()
    .setCustomId(`tnt:rejmodal:${appId}`)
    .setTitle('Reject Application')
    .addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('reason').setLabel('Reason (sent to applicant)').setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(500),
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('days').setLabel('Cooldown in days (0 = no cooldown)').setStyle(TextInputStyle.Short).setRequired(true).setValue(String(ROLE.cooldownDays)).setMaxLength(3),
      ),
    );
}

function failModal(appId) {
  return new ModalBuilder()
    .setCustomId(`tnt:failmodal:${appId}`)
    .setTitle('Fail Tryout — Start Cooldown')
    .addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('reason').setLabel('Feedback (sent to applicant)').setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(500),
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('days').setLabel('Cooldown in days').setStyle(TextInputStyle.Short).setRequired(true).setValue(String(ROLE.cooldownDays)).setMaxLength(3),
      ),
    );
}

function parseDays(value) {
  const days = Number.parseInt(String(value).trim(), 10);
  if (!Number.isFinite(days) || days < 0) return ROLE.cooldownDays;
  return Math.min(days, 365);
}

async function replyEphemeral(interaction, payload) {
  if (interaction.deferred || interaction.replied) {
    await interaction.followUp({ ...payload, flags: MessageFlags.Ephemeral }).catch(() => {});
  } else {
    await interaction.reply({ ...payload, flags: MessageFlags.Ephemeral }).catch(() => {});
  }
}

/** Creates the private application ticket and posts the review panel. */
async function submitApplication(interaction, store, client) {
  const guild = interaction.guild;
  const user = interaction.user;
  const key = `${guild.id}:${user.id}`;
  const data = ensure(store);

  const answers = { ...(pendingAnswers.get(key) || {}) };
  const fields = interaction.fields;
  for (const id of ['region', 'ping', 'reason', 'available', 'agree']) {
    answers[id] = fields.getTextInputValue(id).trim();
  }
  pendingAnswers.delete(key);

  if (!/^yes|^y$/i.test(answers.agree)) {
    await replyEphemeral(interaction, {
      content: '❌ You must agree to the TNT rules to apply. Press **Apply for TNT** again when you are ready.',
    });
    return;
  }

  const cooldown = cooldownFor(store, guild.id, user.id);
  if (cooldown && cooldown.expiresAt > Date.now()) {
    await replyEphemeral(interaction, {
      content: `⏳ You are in cooldown. You can apply again on ${formatDate(cooldown.expiresAt)}.`,
    });
    return;
  }
  if (activeApplication(store, guild.id, user.id)) {
    await replyEphemeral(interaction, {
      content: '📄 You already have an active application. Please wait for staff to review it.',
    });
    return;
  }

  const category = guild.channels.cache.find(
    (channel) => channel.type === ChannelType.GuildCategory && channel.name.includes('recruitment'),
  );
  if (!category) {
    await replyEphemeral(interaction, { content: '⚠️ I cannot find the RECRUITMENT category. Please tell staff.' });
    return;
  }

  const id = store.newId('a');
  const app = {
    id,
    guildId: guild.id,
    userId: user.id,
    username: user.username,
    discordName: answers.discordName || user.username,
    ign: answers.ign || 'unknown',
    edition: answers.edition || '',
    pvpModes: answers.pvpModes || '',
    experience: answers.experience || '',
    region: answers.region || '',
    ping: answers.ping || '',
    reason: answers.reason || '',
    available: answers.available || '',
    status: 'pending_review',
    ticketChannelId: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    decidedBy: null,
    decidedAt: null,
    decisionReason: '',
    cooldownUntil: null,
  };
  data.applications[id] = app;
  store.save();

  const base = `🎫・app-${slugify(app.discordName) || 'applicant'}`.slice(0, 90).replace(/-$/, '');
  let name = base;
  let counter = 2;
  while (guild.channels.cache.some((channel) => channel.name === name)) {
    name = `${base}-${counter}`;
    counter += 1;
  }

  const applicantRole = roleByName(guild, 'TNT・Applicant');
  const overwrites = [{ id: guild.id, allow: [], deny: [PermissionFlagsBits.ViewChannel] }];
  overwrites.push({
    id: user.id,
    allow: [
      PermissionFlagsBits.ViewChannel,
      PermissionFlagsBits.ReadMessageHistory,
      PermissionFlagsBits.SendMessages,
      PermissionFlagsBits.EmbedLinks,
      PermissionFlagsBits.AttachFiles,
      PermissionFlagsBits.AddReactions,
    ],
    deny: [],
  });
  // Profile F: only the ticket owner, assigned recruiters/managers, leadership and the bot.
  const TICKET_STAFF = [
    'TNT・Founder',
    'TNT・Leader',
    'TNT・Co-Leader',
    'TNT・Administrator',
    'TNT・Manager',
    'TNT・Recruiter',
  ];
  for (const roleName of TICKET_STAFF) {
    const role = roleByName(guild, roleName);
    if (role) {
      overwrites.push({
        id: role.id,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.ReadMessageHistory,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.EmbedLinks,
          PermissionFlagsBits.AttachFiles,
          PermissionFlagsBits.AddReactions,
          PermissionFlagsBits.ManageMessages,
          PermissionFlagsBits.ManageThreads,
          PermissionFlagsBits.PinMessages,
          PermissionFlagsBits.CreatePublicThreads,
          PermissionFlagsBits.SendMessagesInThreads,
          PermissionFlagsBits.UseApplicationCommands,
        ],
        deny: [],
      });
    }
  }
  const botRole = roleByName(guild, 'TNT・Bot');
  if (botRole) {
    overwrites.push({
      id: botRole.id,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.EmbedLinks,
        PermissionFlagsBits.AttachFiles,
        PermissionFlagsBits.AddReactions,
        PermissionFlagsBits.ManageMessages,
        PermissionFlagsBits.ManageChannels,
        PermissionFlagsBits.ManageThreads,
        PermissionFlagsBits.PinMessages,
        PermissionFlagsBits.CreatePublicThreads,
        PermissionFlagsBits.SendMessagesInThreads,
        PermissionFlagsBits.UseApplicationCommands,
      ],
      deny: [],
    });
  }
  const TICKET_DENIED = [
    'TNT・Tester',
    'TNT・Moderator',
    'TNT・Applicant',
    'TNT・Testing',
    'TNT・Cooldown',
    'TNT・Trial',
    'TNT・Member',
    'TNT・Veteran',
    'TNT・Elite',
    'TNT・Ally',
  ];
  for (const roleName of TICKET_DENIED) {
    const role = roleByName(guild, roleName);
    if (role) overwrites.push({ id: role.id, allow: [], deny: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory] });
  }

  let ticket;
  try {
    ticket = await guild.channels.create({
      name,
      type: ChannelType.GuildText,
      parent: category.id,
      permissionOverwrites: overwrites,
      topic: `TNT application ${id} • ${app.ign} • status ${app.status}`,
      reason: `Application ${id}`,
    });
    guild.channels.cache.set(ticket.id, ticket);
    app.ticketChannelId = ticket.id;
    store.save();
  } catch (error) {
    console.error('Could not create application ticket:', error.message);
    delete data.applications[id];
    store.save();
    await replyEphemeral(interaction, { content: `⚠️ I could not open your application ticket: ${error.message}` });
    return;
  }

  const embed = tntEmbed({
    color: COLORS.purple,
    author: 'TNT RECRUITMENT • NEW APPLICATION',
    authorIcon: iconFor(guild, 128),
    thumbnail: iconFor(user, 256) ?? iconFor(guild, 256),
    key: `application ${id}`,
  })
    .setTitle('New Application')
    .setDescription(
      [
        quote(`New application from <@${user.id}> (\`${user.tag}\`).`),
        '',
        smallNote('Staff: read the answers, then use the review buttons below this message.'),
      ].join('\n'),
    )
    .addFields(
      { name: '👤 Applicant', value: `<@${user.id}>`, inline: true },
      { name: '📌 Status', value: '**Pending Review**', inline: true },
      { name: '✅ Agreed to rules', value: '**YES**', inline: true },
      { name: '⛏️ Minecraft IGN', value: `**${short(app.ign, 100)}**`, inline: true },
      { name: '💬 Discord', value: short(app.discordName, 100), inline: true },
      { name: '🕹️ Edition', value: short(app.edition, 100), inline: true },
      { name: '📍 Region', value: short(app.region, 100), inline: true },
      { name: '🌐 Average ping', value: short(app.ping, 100), inline: true },
      { name: '🗓️ Available for tryout', value: short(app.available, 100), inline: true },
      { name: '🎮 Game modes', value: short(app.pvpModes), inline: false },
      { name: '📈 Experience', value: short(app.experience), inline: false },
      { name: '❓ Why join TNT', value: short(app.reason), inline: false },
    );

  await ticket
    .send(
      tntPayload(embed, {
        content: `<@${user.id}>`,
        components: [reviewRow(id)],
        allowedMentions: { users: [user.id] },
      }),
    )
    .catch((error) => {
      console.error('Could not post review panel:', error.message);
    });

  // Send the link in a DM too, so the applicant knows where the ticket is.
  await user
    .send({
      content: `📄 Your TNT application ticket is open: <#${ticket.id}>\nOpen this channel in the server to see your application. Staff will review it there.`,
      allowedMentions: { parse: [] },
    })
    .catch(() => {});

  const recruiter = roleByName(guild, 'TNT・Recruiter');
  const tester = roleByName(guild, 'TNT・Tester');
  const ping = [recruiter, tester].filter(Boolean).map((role) => `<@&${role.id}>`).join(' ');
  if (ping) {
    await ticket
      .send({ content: `${ping} — new application from <@${user.id}> is ready for review.`, allowedMentions: { roles: [recruiter?.id, tester?.id].filter(Boolean) } })
      .catch(() => {});
  }

  const reviewEmbed = tntEmbed({ key: 'apply', color: COLORS.blue })
    .setTitle(`New Application — ${short(app.ign, 60)}`)
    .setDescription(`Submitted by <@${user.id}>. Review in <#${ticket.id}>.`)
    .addFields(
      { name: 'Applicant', value: `<@${user.id}>`, inline: true },
      { name: 'IGN', value: short(app.ign, 100), inline: true },
      { name: 'Edition', value: short(app.edition, 100), inline: true },
      { name: 'Region', value: short(app.region, 100), inline: true },
      { name: 'Review channel', value: `<#${ticket.id}>`, inline: true },
    );
  await sendTo(guild, 'application-review', { ...tntPayload(reviewEmbed, { allowedMentions: { parse: [] } }) });

  await sendTo(guild, 'application-status', { ...tntPayload(statusEmbed(app, 'Your application was received. Staff will review it soon.', guild)) });
  console.log(`Application ${id} created by ${user.tag} (${app.ign}) -> ${ticket.id}`);
  await replyEphemeral(interaction, {
    content: `✅ Your application was submitted! Go to <#${ticket.id}> to see it. Staff will review it soon.`,
  });
}

/** Handles buttons with customId starting with "tnt:". */
export async function handleRecruitButton(interaction, store, client) {
  const guild = interaction.guild;
  if (!guild) {
    await replyEphemeral(interaction, { content: 'This only works inside the TNT server.' });
    return;
  }
  const parts = interaction.customId.split(':');
  const verb = parts[1];
  const appId = parts[3];
  const data = ensure(store);

  // The community server (TNT ‖ T_T) uses its own simple join-TNT flow.
  if (guild.id === COMMUNITY_GUILD_ID && (verb === 'apply' || verb === 'apply2' || verb === 'app')) {
    const applyChannel = guild.channels.cache.find(
      (channel) => (channel.type === ChannelType.GuildText || channel.type === ChannelType.GuildAnnouncement) && channel.name.includes('apply-for-tnt'),
    );
    await replyEphemeral(interaction, {
      content: applyChannel
        ? `📝 To join TNT in this server, open the **REQUIREMENTS** category and press **Apply for TNT** in <#${applyChannel.id}>.`
        : '📝 To join TNT in this server, open the **REQUIREMENTS** category and press **Apply for TNT** in the apply channel.',
    });
    return;
  }

  // Acknowledge early for paths that do not show a modal, so the 3s limit is not hit.
  const willShowModal =
    verb === 'apply' ||
    verb === 'apply2' ||
    (verb === 'app' && (parts[2] === 'reject' || parts[2] === 'fail'));
  if (!willShowModal) {
    await interaction.deferUpdate().catch(() => {});
  }

  if (verb === 'verify') {
    const cfg = getVerification(store, guild.id);
    if (cfg.enabled === false) {
      await replyEphemeral(interaction, { content: '🔒 Verification is closed right now. Please ask staff.' });
      return;
    }
    const role = verificationRole(guild, cfg);
    if (!role) {
      await replyEphemeral(interaction, { content: '⚠️ The verify role is missing. Please tell staff.' });
      return;
    }
    if (interaction.member?.roles?.cache?.has(role.id)) {
      await replyEphemeral(interaction, { content: `✅ You are already verified. You have the **${role.name}** role.` });
      return;
    }
    const ok = await addRole(guild, interaction.user.id, role.name, 'Verified in TNT server');
    // Private reply: the verify panel is a V2 message and must stay in place.
    const custom = cfg.successMessage.trim();
    const message = ok
      ? (custom ||
          `✅ You are verified! You now have the **${role.name}** role.\nRead the recruitment channels and press **Apply for TNT** in 📝・apply-for-tnt when you are ready.`)
          .replace(/\{role\}/gi, `<@&${role.id}>`)
          .replace(/\{roleName\}/gi, role.name)
      : '⚠️ I could not give you the verify role. Please tell staff.';
    await replyEphemeral(interaction, { content: message });
    return;
  }

  if (verb === 'apply') {
    const member = interaction.member ?? guild.members.cache.get(interaction.user.id) ?? null;
    const applicantRole = roleByName(guild, 'TNT・Applicant');
    const testingRole = roleByName(guild, 'TNT・Testing');
    const hasAccess =
      member &&
      ((applicantRole && member.roles.cache.has(applicantRole.id)) || (testingRole && member.roles.cache.has(testingRole.id)));
    if (!hasAccess) {
      await replyEphemeral(interaction, {
        content: '🛡️ You must verify first. Go to ✅・verify-here and press **Verify**.',
      });
      return;
    }
    const cooldown = cooldownFor(store, guild.id, interaction.user.id);
    if (cooldown && cooldown.expiresAt > Date.now()) {
      await replyEphemeral(interaction, {
        content: `⏳ You are in cooldown until ${formatDate(cooldown.expiresAt)}. You cannot apply again before that.`,
      });
      return;
    }
    const active = activeApplication(store, guild.id, interaction.user.id);
    if (active) {
      await replyEphemeral(interaction, {
        content: active.ticketChannelId
          ? `📄 You already have an active application: <#${active.ticketChannelId}>`
          : '📄 You already have an active application. Please wait for staff.',
      });
      return;
    }
    await interaction.showModal(applyModal1());
    return;
  }

  if (verb === 'apply2') {
    const key = `${guild.id}:${interaction.user.id}`;
    if (!pendingAnswers.get(key)) {
      await replyEphemeral(interaction, { content: '⌛ Your application expired. Press **Apply for TNT** to start again.' });
      return;
    }
    await interaction.showModal(applyModal2());
    return;
  }

  if (verb === 'app') {
    const action = parts[2];
    const app = data.applications[appId];
    if (!app || app.guildId !== guild.id) {
      await replyEphemeral(interaction, { content: 'This application no longer exists.' });
      return;
    }
    if (!isStaff(interaction)) {
      await replyEphemeral(interaction, { content: 'Only TNT staff can use these buttons.' });
      return;
    }
    if (!ACTIVE_STATUSES.includes(app.status) && action !== 'moreinfo') {
      await replyEphemeral(interaction, { content: 'This application is already closed.' });
      return;
    }

    if (action === 'approve') {
      app.status = 'approved_for_tryout';
      app.updatedAt = new Date().toISOString();
      app.decidedBy = interaction.user.id;
      store.save();
      await addRole(guild, app.userId, 'TNT・Testing', 'Approved for tryout');
      const embed = tntEmbed({
        color: COLORS.blue,
        author: 'TNT RECRUITMENT • APPROVED FOR TRYOUT',
        authorIcon: iconFor(guild, 128),
        thumbnail: iconFor(guild, 256),
        key: `review ${app.id}`,
      })
        .setTitle('Approved for Tryout')
        .setDescription(
          [
            quote(`<@${app.userId}> (IGN **${short(app.ign, 100)}**) was approved for a tryout by <@${interaction.user.id}>.`),
            '',
            '### Next steps for testers',
            '**01** · Agree on a tryout date and time with the applicant.',
            '**02** · Post the details in 🗓️・tryout-schedule.',
            '**03** · Move the applicant to the correct test room in ⚔️・tryout-zone.',
            '**04** · After the test, press **Pass Tryout**, **Pending** or **Fail Tryout** below.',
          ].join('\n'),
        )
        .addFields(
          { name: '👤 Applicant', value: `<@${app.userId}>`, inline: true },
          { name: '⛏️ Minecraft IGN', value: `**${short(app.ign, 100)}**`, inline: true },
          { name: '🛡️ Approved by', value: `<@${interaction.user.id}>`, inline: true },
        );
      await interaction.editReply(stripActionRows(interaction.message)).catch(() => {});
      await interaction.message.channel
        .send(
          tntPayload(embed, {
            content: `<@${app.userId}>`,
            components: [resultRow(app.id)],
            allowedMentions: { users: [app.userId] },
          }),
        )
        .catch((error) => console.error('approve post failed:', error.message));
      await sendTo(guild, 'application-status', {
        ...tntPayload(statusEmbed(app, 'You are approved for a tryout. A tester will contact you to schedule it.', guild)),
      });
      await sendTo(guild, 'tryout-queue', {
        ...tntPayload(
          tntEmbed({
            color: COLORS.blue,
            author: 'TNT RECRUITMENT • TRYOUT QUEUE',
            authorIcon: iconFor(guild, 128),
            thumbnail: iconFor(guild, 256),
            key: `queue ${app.id}`,
          })
            .setTitle('Tryout Queue')
            .setDescription(quote(`<@${app.userId}> joined the tryout queue.`))
            .addFields(
              { name: '👤 Applicant', value: `<@${app.userId}>`, inline: true },
              { name: '⛏️ Minecraft IGN', value: `**${short(app.ign, 100)}**`, inline: true },
              { name: '🛡️ Approved by', value: `<@${interaction.user.id}>`, inline: true },
              { name: '🎮 Game modes', value: short(app.pvpModes), inline: false },
              { name: '🗓️ Available', value: short(app.available), inline: false },
            ),
        ),
      });
      await dmUser(client, app.userId, {
        ...tntPayload(
          tntEmbed({
            color: COLORS.blue,
            author: 'TNT RECRUITMENT',
            authorIcon: iconFor(guild, 128),
            key: `status ${app.id}`,
          })
            .setTitle("You're Approved for a TNT Tryout!")
            .setDescription(
              [
                quote('Your application was approved for a tryout.'),
                '',
                `A tester will contact you in <#${app.ticketChannelId}>. Be ready for your selected game mode.`,
              ].join('\n'),
            ),
        ),
      });
      return;
    }

    if (action === 'moreinfo') {
      app.status = 'more_info';
      app.updatedAt = new Date().toISOString();
      store.save();
      await interaction.message.channel
        .send({
          content: `<@${app.userId}> — staff needs more information about your application. Please answer here.`,
          allowedMentions: { users: [app.userId] },
        })
        .catch(() => {});
      await sendTo(guild, 'application-status', {
        ...tntPayload(statusEmbed(app, 'Staff needs more information. Please check your application ticket.', guild)),
      });
      await replyEphemeral(interaction, { content: '❓ Asked the applicant for more information.' });
      return;
    }

    if (action === 'reject') {
      await interaction.showModal(rejectModal(app.id));
      return;
    }

    if (action === 'fail') {
      await interaction.showModal(failModal(app.id));
      return;
    }

    if (action === 'pending') {
      app.status = 'pending_result';
      app.updatedAt = new Date().toISOString();
      store.save();
      const embed = tntEmbed({
        color: COLORS.orange,
        author: 'TNT RECRUITMENT • TRYOUT RESULT',
        authorIcon: iconFor(guild, 128),
        thumbnail: iconFor(guild, 256),
        key: `result ${app.id}`,
      })
        .setTitle('Tryout Pending')
        .setDescription(
          [
            quote('Your tryout is not yet complete.'),
            '',
            'Your application is currently pending further evaluation.',
            'Please wait for staff to contact you with the next steps.',
          ].join('\n'),
        )
        .addFields(
          { name: '👤 Applicant', value: `<@${app.userId}>`, inline: true },
          { name: '⛏️ Minecraft IGN', value: `**${short(app.ign, 100)}**`, inline: true },
          { name: '📌 Result', value: '**Tryout Pending**', inline: true },
        );
      await interaction.message.channel
        .send(
          tntPayload(embed, {
            content: `<@${app.userId}>`,
            allowedMentions: { users: [app.userId] },
          }),
        )
        .catch(() => {});
      await sendTo(guild, 'tryout-results', { ...tntPayload(embed) });
      await sendTo(guild, 'application-status', { ...tntPayload(statusEmbed(app, 'Your tryout is pending further evaluation.', guild)) });
      await replyEphemeral(interaction, { content: '⏳ Marked as pending.' });
      return;
    }

    if (action === 'pass') {
      app.status = 'passed';
      app.updatedAt = new Date().toISOString();
      app.decidedBy = interaction.user.id;
      app.decidedAt = new Date().toISOString();
      store.save();
      const { cooldowns } = data;
      delete cooldowns[`${guild.id}:${app.userId}`];
      await removeRole(guild, app.userId, 'TNT・Applicant', 'Accepted into TNT');
      await removeRole(guild, app.userId, 'TNT・Testing', 'Accepted into TNT');
      await removeRole(guild, app.userId, 'TNT・Cooldown', 'Accepted into TNT');
      await addRole(guild, app.userId, 'TNT・Trial', 'Passed TNT tryout');
      const embed = tntEmbed({
        color: COLORS.green,
        author: 'TNT RECRUITMENT • TRYOUT RESULT',
        authorIcon: iconFor(guild, 128),
        thumbnail: iconFor(guild, 256),
        key: `result ${app.id}`,
      })
        .setTitle('Tryout Passed')
        .setDescription(
          [
            quote('Congratulations! You passed your TNT recruitment tryout.'),
            '',
            'Your performance was approved by our testing staff.',
            '',
            '**Welcome to TNT!** Your official team access is granted now.',
          ].join('\n'),
        )
        .addFields(
          { name: '👤 Applicant', value: `<@${app.userId}>`, inline: true },
          { name: '⛏️ Minecraft IGN', value: `**${short(app.ign, 100)}**`, inline: true },
          { name: '🏆 Result', value: '**Accepted**', inline: true },
          { name: '🎭 Role given', value: '`TNT・Trial`', inline: true },
          { name: '🥇 Decided by', value: `<@${interaction.user.id}>`, inline: true },
        );
      await interaction.message.channel
        .send(
          tntPayload(embed, {
            content: `<@${app.userId}>`,
            allowedMentions: { users: [app.userId] },
          }),
        )
        .catch(() => {});
      await interaction.message.edit(stripActionRows(interaction.message)).catch(() => {});
      await sendTo(guild, 'tryout-results', { ...tntPayload(embed) });
      await sendTo(guild, 'application-status', { ...tntPayload(statusEmbed(app, 'You passed your tryout. Welcome to TNT!', guild)) });
      await dmUser(client, app.userId, { ...tntPayload(embed) });
      await updateRoster(guild, store);
      store.data.achievements = store.data.achievements || [];
      store.data.achievements.push({ text: `<@${app.userId}> (IGN ${app.ign}) passed the TNT tryout and joined the team.`, at: Date.now() });
      store.save();
      const achChannel = findTextChannel(guild, 'team-announcements');
      if (achChannel) await achChannel.send({ content: `🏆 Achievement unlocked: <@${app.userId}> (IGN ${app.ign}) passed the TNT tryout.`, allowedMentions: { parse: [] } }).catch(() => {});
      await replyEphemeral(interaction, { content: `🏆 <@${app.userId}> passed. Trial role given.` });
      if (app.ticketChannelId) {
        const ch = guild.channels.cache.get(app.ticketChannelId);
        if (ch) setTimeout(() => ch.delete('Application passed').catch(() => {}), 15000);
      }
      return;
    }
  }

  await replyEphemeral(interaction, { content: 'Unknown action.' });
}

/** Handles modal submits with customId starting with "tnt:". */
export async function handleRecruitModal(interaction, store, client) {
  const guild = interaction.guild;
  const verb = interaction.customId.split(':')[1];
  const data = ensure(store);

  try {
    if (verb === 'apply1') {
      const key = `${guild.id}:${interaction.user.id}`;
      const previous = pendingAnswers.get(key) || {};
      for (const id of ['ign', 'discordName', 'edition', 'pvpModes', 'experience']) {
        previous[id] = interaction.fields.getTextInputValue(id).trim();
      }
      pendingAnswers.set(key, previous);
      const embed = tntEmbed({
        color: COLORS.gold,
        author: 'TNT RECRUITMENT • APPLICATION',
        key: 'application draft',
      })
        .setTitle('Step 1 Saved')
        .setDescription(
          [
            quote('Your first answers are saved. Continue to the last 5 questions.'),
            '',
            smallNote('Press Continue below. The answers expire after a short time.'),
          ].join('\n'),
        )
        .addFields(
          { name: '⛏️ Minecraft IGN', value: `**${short(previous.ign, 100)}**`, inline: true },
          { name: '💬 Discord', value: short(previous.discordName, 100), inline: true },
          { name: '🕹️ Edition', value: short(previous.edition, 100), inline: true },
        );
      await interaction.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});
      await interaction.editReply(
        tntPayload(embed, {
          components: [
            new ActionRowBuilder().addComponents(
              new ButtonBuilder().setCustomId('tnt:apply2').setLabel('Continue application').setStyle(ButtonStyle.Primary),
            ),
          ],
          flags: MessageFlags.Ephemeral,
        }),
      );
      return;
    }

    if (verb === 'apply2') {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});
      await submitApplication(interaction, store, client);
      return;
    }

    if (verb === 'rejmodal' || verb === 'failmodal') {
      const appId = interaction.customId.split(':')[2];
      const app = data.applications[appId];
      if (!app) {
        await replyEphemeral(interaction, { content: 'This application no longer exists.' });
        return;
      }
      if (!isStaff(interaction)) {
        await replyEphemeral(interaction, { content: 'Only TNT staff can do this.' });
        return;
      }
      const reason = interaction.fields.getTextInputValue('reason').trim();
      const days = parseDays(interaction.fields.getTextInputValue('days'));
      const now = Date.now();
      const expiresAt = now + days * DAY;
      app.decidedBy = interaction.user.id;
      app.decidedAt = new Date(now).toISOString();
      app.decisionReason = reason;
      app.updatedAt = new Date().toISOString();

      if (verb === 'rejmodal') {
        app.status = 'rejected';
        await removeRole(guild, app.userId, 'TNT・Testing', 'Application rejected');
        await removeRole(guild, app.userId, 'TNT・Applicant', 'Application rejected');
        if (days > 0) {
          await addRole(guild, app.userId, 'TNT・Cooldown', `Cooldown after rejection (${days} days)`);
          data.cooldowns[`${guild.id}:${app.userId}`] = { guildId: guild.id, userId: app.userId, appId: app.id, reason, rejectedAt: now, expiresAt };
          app.cooldownUntil = new Date(expiresAt).toISOString();
        }
        store.save();
        const embed = tntEmbed({
          color: COLORS.red,
          author: 'TNT RECRUITMENT • APPLICATION RESULT',
          authorIcon: iconFor(guild, 128),
          thumbnail: iconFor(guild, 256),
          key: `result ${app.id}`,
        })
          .setTitle('Application Rejected')
          .setDescription(
            [
              quote('Your application was reviewed by TNT staff.'),
              '',
              '### Reason',
              short(reason),
              '',
              days > 0
                ? `You can apply again on ${formatDate(expiresAt)}.`
                : 'You can apply again at any time.',
              '',
              smallNote('Use this time to improve your skills and prepare for your next attempt.'),
            ].join('\n'),
          )
          .addFields(
            { name: '👤 Applicant', value: `<@${app.userId}>`, inline: true },
            { name: '⛏️ Minecraft IGN', value: `**${short(app.ign, 100)}**`, inline: true },
            { name: '📌 Status', value: '**Application Rejected**', inline: true },
            { name: '⏳ Cooldown ends', value: days > 0 ? formatDate(expiresAt) : 'No cooldown', inline: false },
          );
        await interaction.message.channel
          .send(
            tntPayload(embed, {
              content: `<@${app.userId}>`,
              allowedMentions: { users: [app.userId] },
            }),
          )
          .catch(() => {});
        await interaction.message.edit(stripActionRows(interaction.message)).catch(() => {});
        await replyEphemeral(interaction, { content: `❌ Application rejected. ${days > 0 ? `Cooldown set for ${days} days.` : 'No cooldown set.'}` });
        await sendTo(guild, 'application-status', { ...tntPayload(statusEmbed(app, days > 0 ? `Rejected. You can reapply on ${formatDate(expiresAt)}.` : 'Rejected. You can apply again at any time.', guild)) });
        await sendTo(guild, 'rejected-applicants', {
          ...tntPayload(
            tntEmbed({
              color: COLORS.red,
              author: 'TNT RECRUITMENT • REJECTED APPLICATION',
              authorIcon: iconFor(guild, 128),
              thumbnail: iconFor(guild, 256),
              key: `reject ${app.id}`,
            })
              .setTitle('Rejected Application')
              .setDescription(quote(`Application from <@${app.userId}> was rejected by <@${interaction.user.id}>.`))
              .addFields(
                { name: '👤 Applicant', value: `<@${app.userId}>`, inline: true },
                { name: '⛏️ Minecraft IGN', value: `**${short(app.ign, 100)}**`, inline: true },
                { name: '🛡️ Rejected by', value: `<@${interaction.user.id}>`, inline: true },
                { name: '🕒 Rejected at', value: formatDate(now), inline: false },
                { name: '📝 Reason', value: short(reason), inline: false },
                { name: '⏳ Cooldown ends', value: days > 0 ? formatDate(expiresAt) : 'No cooldown', inline: false },
              ),
          ),
        });
        await dmUser(client, app.userId, { ...tntPayload(embed) });
        if (app.ticketChannelId) {
          const ch = guild.channels.cache.get(app.ticketChannelId);
          if (ch) setTimeout(() => ch.delete('Application rejected').catch(() => {}), 15000);
        }
        return;
      }

      // failmodal
      app.status = 'failed';
      await removeRole(guild, app.userId, 'TNT・Testing', 'Tryout failed');
      await removeRole(guild, app.userId, 'TNT・Applicant', 'Tryout failed');
      if (days > 0) {
        await addRole(guild, app.userId, 'TNT・Cooldown', `7-day cooldown (${days} days)`);
        data.cooldowns[`${guild.id}:${app.userId}`] = { guildId: guild.id, userId: app.userId, appId: app.id, reason, rejectedAt: now, expiresAt };
        app.cooldownUntil = new Date(expiresAt).toISOString();
      }
      store.save();
      const embed = tntEmbed({
        color: COLORS.red,
        author: 'TNT RECRUITMENT • TRYOUT RESULT',
        authorIcon: iconFor(guild, 128),
        thumbnail: iconFor(guild, 256),
        key: `result ${app.id}`,
      })
        .setTitle('Tryout Not Passed')
        .setDescription(
          [
            quote('You did not pass your TNT recruitment tryout this time.'),
            '',
            '### Feedback',
            short(reason),
            '',
            days > 0
              ? `You can apply again on ${formatDate(expiresAt)}.`
              : 'You can apply again at any time.',
            '',
            smallNote('Use this time to improve your skills. Thank you for trying out for TNT.'),
          ].join('\n'),
        )
        .addFields(
          { name: '👤 Applicant', value: `<@${app.userId}>`, inline: true },
          { name: '⛏️ Minecraft IGN', value: `**${short(app.ign, 100)}**`, inline: true },
          { name: '📌 Result', value: '**Tryout Not Passed**', inline: true },
          { name: '⏳ Cooldown ends', value: days > 0 ? formatDate(expiresAt) : 'No cooldown', inline: false },
        );
      await interaction.message.channel
        .send(
          tntPayload(embed, {
            content: `<@${app.userId}>`,
            allowedMentions: { users: [app.userId] },
          }),
        )
        .catch(() => {});
      await interaction.message.edit(stripActionRows(interaction.message)).catch(() => {});
      await replyEphemeral(interaction, { content: `❌ Tryout failed. ${days > 0 ? `Cooldown set for ${days} days (ends ${formatDate(expiresAt)}).` : 'No cooldown set.'}` });
      await sendTo(guild, 'tryout-results', { ...tntPayload(embed) });
      await sendTo(guild, 'application-status', { ...tntPayload(statusEmbed(app, days > 0 ? `Tryout not passed. You can reapply on ${formatDate(expiresAt)}.` : 'Tryout not passed.', guild)) });
      await sendTo(guild, 'rejected-applicants', {
        ...tntPayload(
          tntEmbed({
            color: COLORS.red,
            author: 'TNT RECRUITMENT • FAILED TRYOUT',
            authorIcon: iconFor(guild, 128),
            thumbnail: iconFor(guild, 256),
            key: `fail ${app.id}`,
          })
            .setTitle('Failed Tryout')
            .setDescription(quote(`<@${app.userId}> did not pass the tryout. Set by <@${interaction.user.id}>.`))
            .addFields(
              { name: '👤 Applicant', value: `<@${app.userId}>`, inline: true },
              { name: '⛏️ Minecraft IGN', value: `**${short(app.ign, 100)}**`, inline: true },
              { name: '🛡️ Set by', value: `<@${interaction.user.id}>`, inline: true },
              { name: '🕒 Failed at', value: formatDate(now), inline: false },
              { name: '📝 Feedback', value: short(reason), inline: false },
              { name: '⏳ Cooldown ends', value: days > 0 ? formatDate(expiresAt) : 'No cooldown', inline: false },
            ),
        ),
      });
      await dmUser(client, app.userId, { ...tntPayload(embed) });
      if (app.ticketChannelId) {
        const ch = guild.channels.cache.get(app.ticketChannelId);
        if (ch) setTimeout(() => ch.delete('Application failed tryout').catch(() => {}), 15000);
      }
      return;
    }
  } catch (error) {
    console.error('Recruitment modal failed:', error);
    await replyEphemeral(interaction, { content: `⚠️ Something went wrong: ${error.message}` });
  }
}

/**
 * Warns and deletes application ("join TNT") tickets that had no messages
 * for 24 hours. The application then expires, so the user can apply again.
 */
export async function processApplicationTickets(client, store) {
  const data = ensure(store);
  const now = Date.now();
  let changed = false;
  for (const app of Object.values(data.applications)) {
    if (!app || !app.guildId || !app.ticketChannelId) continue;
    const guild = client.guilds.cache.get(app.guildId);
    if (!guild) continue;
    const channel =
      guild.channels.cache.get(app.ticketChannelId) ??
      (await guild.channels.fetch(app.ticketChannelId).catch(() => null));
    if (!channel) {
      if (app.autoDeleteWarnedAt) {
        delete app.autoDeleteWarnedAt;
        changed = true;
      }
      continue;
    }
    if (!ACTIVE_STATUSES.includes(app.status)) {
      // Closed applications already delete their ticket after 15 seconds.
      // If the delete failed, remove the old ticket here.
      const decided = Date.parse(app.decidedAt || app.updatedAt || '') || 0;
      if (now - decided >= 60 * 60 * 1000) {
        await channel.delete('Application closed').catch(() => {});
        app.ticketChannelId = null;
        delete app.autoDeleteWarnedAt;
        changed = true;
      }
      continue;
    }
    const fallback = Date.parse(app.updatedAt || app.createdAt || '') || now;
    const last = await lastHumanMessageAt(channel, client, fallback);
    if (now - last < TICKET_IDLE_MS) {
      if (app.autoDeleteWarnedAt) {
        delete app.autoDeleteWarnedAt;
        changed = true;
      }
      continue;
    }
    if (!app.autoDeleteWarnedAt) {
      app.autoDeleteWarnedAt = now;
      changed = true;
      await channel
        .send({
          content: `⏰ <@${app.userId}> this application ticket had no messages for 24 hours. It will be deleted in 1 hour and the application will expire. Send a message here to keep it open.`,
          allowedMentions: { users: [app.userId] },
        })
        .catch(() => {});
      continue;
    }
    if (now - app.autoDeleteWarnedAt < TICKET_GRACE_MS) continue;
    app.status = 'expired';
    app.updatedAt = new Date(now).toISOString();
    app.ticketChannelId = null;
    delete app.autoDeleteWarnedAt;
    changed = true;
    await channel
      .delete('Application expired after 24 hours of no activity')
      .catch((error) => console.warn('Could not auto-delete application ticket:', error.message));
    await dmUser(client, app.userId, {
      ...tntPayload(
        tntEmbed({
          color: COLORS.gray,
          author: 'TNT RECRUITMENT',
          authorIcon: iconFor(guild, 128),
          key: `expired ${app.id}`,
        })
          .setTitle('Application Ticket Closed')
          .setDescription(
            [
              quote('Your application ticket had no messages for 24 hours, so it was closed.'),
              '',
              'You can apply again in 📝・apply-for-tnt when you are ready.',
            ].join('\n'),
          ),
      ),
    });
    await sendTo(guild, 'application-status', {
      ...tntPayload(statusEmbed(app, 'Your application ticket closed after 24 hours with no messages. You can apply again.', guild)),
    });
    console.log(`Application ${app.id} expired after ticket inactivity.`);
  }
  if (changed) store.save();
}

/** Removes expired cooldowns and gives the Applicant role back. */
export async function processCooldowns(client, store) {
  const data = ensure(store);
  const now = Date.now();
  let changed = false;
  for (const [key, record] of Object.entries(data.cooldowns)) {
    if (!record || record.expiresAt > now) continue;
    const guild = client.guilds.cache.get(record.guildId);
    if (guild) {
      await removeRole(guild, record.userId, 'TNT・Cooldown', 'Cooldown expired');
      await addRole(guild, record.userId, 'TNT・Applicant', 'Cooldown expired — can apply again');
      await dmUser(client, record.userId, {
        ...tntPayload(
          tntEmbed({
            color: COLORS.green,
            author: 'TNT RECRUITMENT',
            authorIcon: iconFor(guild, 128),
            key: `cooldown ${key}`,
          })
            .setTitle('Reapplication Available')
            .setDescription(
              [
                quote('Your 7-day cooldown has ended.'),
                '',
                'You can apply to TNT again in 📝・apply-for-tnt. Good luck!',
              ].join('\n'),
            ),
        ),
      });
      await sendTo(guild, 'application-status', {
        ...tntPayload(
          tntEmbed({
            color: COLORS.green,
            author: 'TNT RECRUITMENT • APPLICATION STATUS',
            authorIcon: iconFor(guild, 128),
            key: `cooldown ${key}`,
          })
            .setTitle('Cooldown Ended')
            .setDescription(quote(`<@${record.userId}> finished their cooldown and can apply again now.`)),
        ),
      });
      console.log(`Cooldown expired for ${record.userId} in ${guild.name}`);
    }
    delete data.cooldowns[key];
    changed = true;
  }
  if (changed) store.save();
}

export function startRecruitment(client, store) {
  const tick = () => {
    processCooldowns(client, store).catch((error) => console.error('Cooldown check failed:', error.message));
  };
  setInterval(tick, 60_000);
  tick();
  const ticketTick = () => {
    processApplicationTickets(client, store).catch((error) =>
      console.error('Application ticket cleanup failed:', error.message),
    );
  };
  setInterval(ticketTick, 5 * 60_000);
  setTimeout(ticketTick, 20_000);
}
