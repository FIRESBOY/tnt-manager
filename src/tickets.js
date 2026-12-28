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
import { isTextChannel, memberHasRole, resolveChannel, resolveRole, slugify } from './utils.js';
import { COLORS, RULE, card, iconFor, note as smallNote, pill, quote, tntEmbed, tntPayload } from './theme.js';

const HOUR = 60 * 60 * 1000;
/** A ticket with no messages for this long gets a warning, then is deleted. */
export const TICKET_IDLE_MS = 24 * HOUR;
/** Time between the warning and the automatic delete. */
export const TICKET_GRACE_MS = HOUR;

/** Time of the newest message that is not from the bot, or the fallback time. */
export async function lastHumanMessageAt(channel, client, fallback) {
  try {
    const messages = await channel.messages.fetch({ limit: 5 });
    const human = messages.find((message) => message.author?.id !== client.user?.id);
    if (human) return human.createdTimestamp;
  } catch {
    // No access or the channel is gone. Use the fallback time.
  }
  return fallback;
}

function uniqueTicketName(guild, typeLabel, username) {
  const base = `ticket-${slugify(typeLabel) || 'support'}-${slugify(username) || 'user'}`
    .replace(/-+/g, '-')
    .slice(0, 90)
    .replace(/-$/, '');
  let name = base;
  let counter = 2;
  while (guild.channels.cache.some((channel) => channel.name === name)) {
    name = `${base}-${counter}`.slice(0, 100);
    counter += 1;
  }
  return name;
}

export async function createTicketSystem({ guild, currentChannel, action, store, client }) {
  const me = guild.members.me;
  if (!me || !me.permissions.has(PermissionFlagsBits.ManageChannels)) {
    return {
      ok: false,
      message: 'I need the "Manage Channels" permission to create a ticket system.',
    };
  }

  const notes = [];
  const warnings = [];

  const panelChannel = resolveChannel(guild, action.panelChannel, currentChannel);
  if (!panelChannel || !isTextChannel(panelChannel)) {
    return { ok: false, message: `I could not find a text channel named "${action.panelChannel}".` };
  }

  let staffRole = resolveRole(guild, action.staffRoleName);
  if (staffRole) {
    notes.push(`Used existing role @${staffRole.name}.`);
  } else {
    try {
      staffRole = await guild.roles.create({
        name: action.staffRoleName,
        permissions: [],
        reason: 'Ticket system setup',
      });
      notes.push(`Created role @${staffRole.name}.`);
    } catch (error) {
      staffRole = null;
      warnings.push(
        `I could not create the staff role "${action.staffRoleName}" (${error.message}). Give the bot "Manage Roles", or create the role by hand.`,
      );
    }
  }

  let category = guild.channels.cache.find(
    (channel) =>
      channel.type === ChannelType.GuildCategory &&
      channel.name.toLowerCase() === action.categoryName.toLowerCase(),
  );

  if (category) {
    notes.push(`Used existing category "${category.name}".`);
    if (staffRole) {
      try {
        await category.permissionOverwrites.edit(staffRole.id, { ViewChannel: true });
      } catch (error) {
        warnings.push(
          `I could not give @${staffRole.name} access to category "${category.name}" (${error.message}).`,
        );
      }
    }
  } else {
    const overwrites = [
      { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
      {
        id: client.user.id,
        allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ManageChannels],
      },
    ];
    if (staffRole) overwrites.push({ id: staffRole.id, allow: [PermissionFlagsBits.ViewChannel] });
    category = await guild.channels.create({
      name: action.categoryName,
      type: ChannelType.GuildCategory,
      reason: 'Ticket system setup',
      permissionOverwrites: overwrites,
    });
    notes.push(`Created hidden category "${category.name}".`);
  }

  const systemId = store.newId('t');
  const embed = tntEmbed({
    color: COLORS.blue,
    key: 'tickets',
  })
    .setDescription(
      [
        `${pill('support')}  **Support Tickets**`,
        '',
        '> Need help from the team? Open a ticket and a staff member will reply in your private channel.',
        '',
        RULE,
        '**✦ How it works**',
        `${pill('01')}  Choose the topic that fits your request.`,
        `${pill('02')}  A private channel opens for you and the staff.`,
        `${pill('03')}  Close the ticket with the button inside when you are done.`,
        '',
        smallNote('Pick a topic below to get started.'),
      ].join('\n'),
    );

  const row = new ActionRowBuilder().addComponents(
    action.ticketTypes.map((type, index) => {
      const button = new ButtonBuilder()
        .setCustomId(`ticket:open:${systemId}:${index}`)
        .setLabel(type.label)
        .setStyle(ButtonStyle.Primary);
      if (type.emoji) button.setEmoji(type.emoji);
      return button;
    }),
  );

  let panelMessage;
  try {
    panelMessage = await panelChannel.send(
      tntPayload(embed, {
        components: [row],
        allowedMentions: { parse: [] },
      }),
    );
  } catch (error) {
    return {
      ok: false,
      message: `I could not post the ticket panel in <#${panelChannel.id}> (${error.message}). The category and role may already exist.`,
    };
  }

  const system = {
    id: systemId,
    guildId: guild.id,
    panelChannelId: panelChannel.id,
    panelMessageId: panelMessage.id,
    categoryId: category.id,
    staffRoleId: staffRole?.id ?? null,
    categoryName: category.name,
    staffRoleName: staffRole?.name ?? null,
    types: action.ticketTypes,
    createdAt: Date.now(),
  };
  store.data.ticketSystems[systemId] = system;
  store.save();

  return {
    ok: warnings.length === 0,
    message: [`Ticket system is live in <#${panelChannel.id}>.`, ...notes, ...warnings].join(' '),
  };
}

/**
 * Warns and deletes support tickets that had no messages for 24 hours.
 * Runs every few minutes from the bot startup.
 */
export async function processTicketCleanup(client, store) {
  const now = Date.now();
  let changed = false;
  const tickets = store.data.tickets || {};
  for (const [channelId, ticket] of Object.entries(tickets)) {
    if (!ticket || !ticket.guildId) continue;
    const guild = client.guilds.cache.get(ticket.guildId);
    if (!guild) continue;
    const channel =
      guild.channels.cache.get(channelId) ??
      (await guild.channels.fetch(channelId).catch(() => null));
    if (!channel) {
      delete tickets[channelId];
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
          content: `⏰ <@${ticket.userId}> this ticket had no messages for 24 hours. It will be deleted in 1 hour. Send a message here to keep it open.`,
          allowedMentions: { users: [ticket.userId] },
        })
        .catch(() => {});
      continue;
    }
    if (now - ticket.warnedAt < TICKET_GRACE_MS) continue;
    delete tickets[channelId];
    changed = true;
    await channel
      .delete('Ticket auto-deleted after 24 hours of no activity')
      .catch((error) => console.warn('Could not auto-delete ticket:', error.message));
  }
  if (changed) store.save();
}

export function startTicketCleanup(client, store) {
  const tick = () => {
    processTicketCleanup(client, store).catch((error) =>
      console.error('Ticket cleanup failed:', error.message),
    );
  };
  setInterval(tick, 5 * 60_000);
  setTimeout(tick, 15_000);
}

export async function handleTicketButton(interaction, verb, rest, store, client) {
  if (verb === 'open') {
    const [systemId, indexText] = rest;
    const system = store.data.ticketSystems[systemId];
    if (!system || system.guildId !== interaction.guildId) {
      await interaction.reply({
        content: 'This ticket panel is no longer active. Ask an admin to set up the ticket system again.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    const type = system.types[Number(indexText)];
    if (!type) {
      await interaction.reply({ content: 'Unknown ticket type.', flags: MessageFlags.Ephemeral });
      return;
    }

    const existing = Object.entries(store.data.tickets).find(
      ([, ticket]) =>
        ticket.guildId === interaction.guildId &&
        ticket.userId === interaction.user.id &&
        ticket.systemId === systemId,
    );
    if (existing) {
      await interaction.reply({
        content: `You already have an open ticket: <#${existing[0]}>.`,
        flags: MessageFlags.Ephemeral,
        allowedMentions: { parse: [] },
      });
      return;
    }

    const guild = interaction.guild;
    const category = guild.channels.cache.get(system.categoryId);
    if (!category) {
      await interaction.reply({
        content: 'The ticket category was deleted. Ask an admin to set up the ticket system again.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    const staffRole = system.staffRoleId ? guild.roles.cache.get(system.staffRoleId) : null;

    const overwrites = [
      { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
      {
        id: interaction.user.id,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ReadMessageHistory,
          PermissionFlagsBits.AttachFiles,
        ],
      },
      {
        id: client.user.id,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.EmbedLinks,
          PermissionFlagsBits.ReadMessageHistory,
          PermissionFlagsBits.ManageChannels,
        ],
      },
    ];
    if (staffRole) {
      overwrites.push({
        id: staffRole.id,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ReadMessageHistory,
          PermissionFlagsBits.ManageMessages,
        ],
      });
    }

    const channel = await guild.channels.create({
      name: uniqueTicketName(guild, type.label, interaction.user.username),
      type: ChannelType.GuildText,
      parent: category.id,
      topic: `Ticket · ${type.label} · opened by ${interaction.user.tag} (${interaction.user.id})`,
      permissionOverwrites: overwrites,
      reason: `Ticket opened by ${interaction.user.tag}`,
    });

    store.data.tickets[channel.id] = {
      systemId,
      guildId: guild.id,
      userId: interaction.user.id,
      type: type.label,
      openedAt: Date.now(),
    };
    store.save();

    const embed = tntEmbed({
      color: COLORS.blue,
      key: `ticket ${channel.id}`,
    })
      .setDescription(
        [
          `${pill(type.label)}  **Support Ticket**`,
          '',
          `> Hello <@${interaction.user.id}>. Tell us what you need below.${staffRole ? ` ${staffRole} will help you here.` : ''}`,
          '',
          RULE,
          '**✦ Next steps**',
          `${pill('01')}  Describe your request in this channel.`,
          `${pill('02')}  Wait for a staff reply. You will get a notification.`,
          `${pill('03')}  Press **Close Ticket** when it is solved.`,
        ].join('\n'),
      )
      .addFields(
        card('Opened by', `<@${interaction.user.id}>`, true),
        card('Topic', type.label, true),
        card('Opened', `<t:${Math.floor(Date.now() / 1000)}:R>`, true),
      );
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`ticket:close:${channel.id}`)
        .setLabel('Close ticket')
        .setStyle(ButtonStyle.Danger)
        .setEmoji('🔒'),
      new ButtonBuilder()
        .setCustomId(`ticket:add:${channel.id}`)
        .setLabel('Add member')
        .setStyle(ButtonStyle.Secondary)
        .setEmoji('➕'),
    );

    await channel.send(
      tntPayload(embed, {
        content: `<@${interaction.user.id}>${staffRole ? ` ${staffRole}` : ''}`,
        components: [row],
        allowedMentions: { users: [interaction.user.id], roles: staffRole ? [staffRole.id] : [] },
      }),
    );

    // Send the link in a DM too, so the user always knows where the ticket is.
    await interaction.user
      .send({
        content: `🎫 Your ticket is open: <#${channel.id}>\nOpen this channel in the server to talk with staff.`,
        allowedMentions: { parse: [] },
      })
      .catch(() => {});

    await interaction.reply({
      content: `Your ticket is open: <#${channel.id}>`,
      flags: MessageFlags.Ephemeral,
      allowedMentions: { parse: [] },
    });
    return;
  }

  if (verb === 'close') {
    const [channelId] = rest;
    const ticket = store.data.tickets[channelId];
    if (!ticket || ticket.guildId !== interaction.guildId) {
      await interaction.reply({
        content: 'This channel is not an open ticket.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    const system = store.data.ticketSystems[ticket.systemId];
    const isOwner = interaction.user.id === ticket.userId;
    const isStaff =
      Boolean(interaction.memberPermissions?.has(PermissionFlagsBits.ManageChannels)) ||
      Boolean(system?.staffRoleId && memberHasRole(interaction.member, system.staffRoleId));
    if (!isOwner && !isStaff) {
      await interaction.reply({
        content: 'Only the ticket owner or a staff member can close this ticket.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    delete store.data.tickets[channelId];
    store.save();

    await interaction.reply({
      content: `🔒 Ticket closed by ${interaction.user}. This channel will be deleted in 5 seconds.`,
      allowedMentions: { parse: [] },
    });
    setTimeout(() => {
      const channel = interaction.guild?.channels.cache.get(channelId);
      if (channel) {
        channel
          .delete(`Ticket closed by ${interaction.user.tag}`)
          .catch((error) => console.warn('Could not delete ticket channel:', error.message));
      }
    }, 5000);
    return;
  }

  if (verb === 'add') {
    const [channelId] = rest;
    const ticket = store.data.tickets[channelId];
    if (!ticket || ticket.guildId !== interaction.guildId) {
      await interaction.reply({ content: 'This channel is not an open ticket.', flags: MessageFlags.Ephemeral });
      return;
    }
    const isOwner = interaction.user.id === ticket.userId;
    const system = store.data.ticketSystems[ticket.systemId];
    const isStaff = Boolean(interaction.memberPermissions?.has(PermissionFlagsBits.ManageChannels)) || Boolean(system?.staffRoleId && interaction.member && interaction.member.roles?.cache?.has(system.staffRoleId));
    if (!isOwner && !isStaff) {
      await interaction.reply({ content: 'Only the ticket owner or staff can add members.', flags: MessageFlags.Ephemeral });
      return;
    }
    const modal = new ModalBuilder().setCustomId(`ticket:addmodal:${channelId}`).setTitle('Add Member to Ticket').addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('user').setLabel('User ID or @mention').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(64),
      ),
    );
    await interaction.showModal(modal);
    return;
  }

  await interaction.reply({ content: 'Unknown ticket action.', flags: MessageFlags.Ephemeral });
}

export async function handleTicketModal(interaction, store, client) {
  if (!interaction.customId.startsWith('ticket:addmodal:')) return;
  const channelId = interaction.customId.split(':')[2];
  const ticket = store.data.tickets[channelId];
  if (!ticket || ticket.guildId !== interaction.guildId) {
    await interaction.reply({ content: 'This channel is not an open ticket.', flags: MessageFlags.Ephemeral });
    return;
  }
  const channel = interaction.guild.channels.cache.get(channelId);
  if (!channel) {
    await interaction.reply({ content: 'Ticket channel not found.', flags: MessageFlags.Ephemeral });
    return;
  }
  const raw = interaction.fields.getTextInputValue('user').trim();
  const id = (raw.match(/\d{15,25}/) || [null])[0];
  if (!id) {
    await interaction.reply({ content: 'Could not find a user id. Paste a mention or the numeric id.', flags: MessageFlags.Ephemeral });
    return;
  }
  try {
    await channel.permissionOverwrites.edit(id, {
      ViewChannel: true,
      SendMessages: true,
      ReadMessageHistory: true,
      AttachFiles: true,
    });
    await interaction.reply({ content: `➕ Added <@${id}> to this ticket.`, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
  } catch (error) {
    await interaction.reply({ content: `Could not add member: ${error.message}`, flags: MessageFlags.Ephemeral });
  }
}
