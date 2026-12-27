import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
  PermissionFlagsBits,
} from 'discord.js';
import { isTextChannel, memberHasRole, resolveChannel, resolveRole } from './utils.js';
import { COLORS, RULE, card, iconFor, note as smallNote, pill, quote, tntEmbed, tntPayload, updatePanelMessage } from './theme.js';

const timers = new Map();

/** Picks unique winners at random. Falls back to all entries if too few remain. */
export function pickWinners(entries, count, exclude = []) {
  const excluded = new Set(exclude);
  let pool = entries.filter((id) => !excluded.has(id));
  if (pool.length < count) pool = [...entries];
  const unique = [...new Set(pool)];
  for (let i = unique.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [unique[i], unique[j]] = [unique[j], unique[i]];
  }
  return unique.slice(0, Math.max(0, Math.min(count, unique.length)));
}

function enterRow(giveawayId, disabled = false) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`giveaway:enter:${giveawayId}`)
      .setLabel('Enter')
      .setStyle(ButtonStyle.Success)
      .setEmoji('🎉')
      .setDisabled(disabled),
  );
}

function baseEmbed(giveaway, { ended = false, winners = [], guildName, icon } = {}) {
  const seconds = Math.floor(giveaway.endsAt / 1000);
  const endedAt = giveaway.endedAt ? Math.floor(giveaway.endedAt / 1000) : null;
  const embed = tntEmbed({
    color: ended ? COLORS.gray : COLORS.gold,
    key: giveaway.id,
    timestamp: ended ? Boolean(endedAt) : true,
  }).setDescription(
    ended
      ? [
          `${pill('giveaway ended')}  **${giveaway.prize}**`,
          '',
          '> This giveaway has ended. Thank you to everyone who entered.',
        ].join('\n')
      : [
          `${pill('giveaway')}  **${giveaway.prize}**`,
          '',
          '> Press **Enter** below to join. Press it again to leave.',
          '',
          RULE,
          '**✦ How to enter**',
          'Click **Enter**. One entry per member.',
        ].join('\n'),
  );

  if (endedAt) embed.setTimestamp(endedAt * 1000);

  if (ended) {
    embed.addFields(
      card('Prize', giveaway.prize, true),
      card('Winners', winners.length ? winners.map((id) => `<@${id}>`).join(', ') : 'No winner', false),
    );
    if (giveaway.hostId) {
      embed.addFields(card('Hosted by', `<@${giveaway.hostId}>`, true));
    }
  } else {
    embed.addFields(
      card('Ends', `<t:${seconds}:R>\n<t:${seconds}:f>`, true),
      card('Winners', `**${giveaway.winners}**`, true),
    );
    if (giveaway.requiredRoleId) {
      embed.addFields(card('Requirement', `<@&${giveaway.requiredRoleId}>`, true));
    }
    if (giveaway.hostId) {
      embed.addFields(card('Hosted by', `<@${giveaway.hostId}>`, true));
    }
  }
  return embed;
}

function clearTimer(giveawayId) {
  const timer = timers.get(giveawayId);
  if (timer) {
    clearTimeout(timer);
    timers.delete(giveawayId);
  }
}

function schedule(client, store, giveaway) {
  clearTimer(giveaway.id);
  const delay = Math.max(0, giveaway.endsAt - Date.now());
  const timer = setTimeout(() => {
    endGiveaway(client, store, giveaway.id).catch((error) =>
      console.error(`Giveaway ${giveaway.id} failed to end:`, error),
    );
  }, delay);
  timers.set(giveaway.id, timer);
}

async function fetchTextChannel(client, channelId) {
  try {
    const channel = await client.channels.fetch(channelId);
    return isTextChannel(channel) ? channel : null;
  } catch {
    return null;
  }
}

export async function startGiveaway({ guild, currentChannel, action, store, client, hostId }) {
  const me = guild.members.me;
  if (!me || !me.permissions.has(PermissionFlagsBits.SendMessages)) {
    return { ok: false, message: 'I need the "Send Messages" permission to start a giveaway.' };
  }

  const channel = resolveChannel(guild, action.channel, currentChannel);
  if (!channel || !isTextChannel(channel)) {
    return { ok: false, message: `I could not find a text channel named "${action.channel}".` };
  }

  let requiredRole = null;
  if (action.requiredRole) {
    requiredRole = resolveRole(guild, action.requiredRole);
    if (!requiredRole) {
      return {
        ok: false,
        message: `I could not find the role "${action.requiredRole}" for the giveaway requirement.`,
      };
    }
  }

  const id = store.newId('g');
  const endsAt = Date.now() + action.durationMinutes * 60_000;
  const giveaway = {
    id,
    guildId: guild.id,
    channelId: channel.id,
    messageId: null,
    prize: action.prize,
    winners: action.winners,
    endsAt,
    requiredRoleId: requiredRole?.id ?? null,
    entries: [],
    ended: false,
    winnerIds: [],
    hostId: hostId ?? null,
    createdAt: Date.now(),
  };

  let message;
  try {
    message = await channel.send(
      tntPayload(baseEmbed(giveaway, { guildName: guild.name, icon: iconFor(guild, 256) }), {
        components: [enterRow(id)],
        allowedMentions: { parse: [] },
      }),
    );
  } catch (error) {
    return { ok: false, message: `I could not post the giveaway in <#${channel.id}> (${error.message}).` };
  }

  giveaway.messageId = message.id;
  store.data.giveaways[id] = giveaway;
  store.save();
  schedule(client, store, giveaway);

  return {
    ok: true,
    message: `Giveaway for "${giveaway.prize}" started in <#${channel.id}>. Ends <t:${Math.floor(endsAt / 1000)}:R> with ${giveaway.winners} winner${giveaway.winners === 1 ? '' : 's'}.`,
  };
}

export async function endGiveaway(client, store, giveawayId) {
  const giveaway = store.data.giveaways[giveawayId];
  if (!giveaway) {
    return { ok: false, message: `I could not find a giveaway with id "${giveawayId}".` };
  }
  if (giveaway.ended) {
    return { ok: false, message: `The giveaway for "${giveaway.prize}" already ended.` };
  }

  clearTimer(giveaway.id);
  giveaway.ended = true;
  giveaway.endedAt = Date.now();
  const winners = pickWinners(giveaway.entries ?? [], giveaway.winners);
  giveaway.winnerIds = winners;
  store.save();

  const channel = await fetchTextChannel(client, giveaway.channelId);
  const embed = baseEmbed(giveaway, {
    ended: true,
    winners,
    guildName: channel?.guild?.name,
    icon: iconFor(channel?.guild, 256),
  });

  if (channel) {
    if (giveaway.messageId) {
      try {
        const message = await channel.messages.fetch(giveaway.messageId);
        const updated = await updatePanelMessage(
          message,
          tntPayload(embed, { components: [enterRow(giveaway.id, true)] }),
          channel,
        );
        if (updated?.id && updated.id !== giveaway.messageId) {
          giveaway.messageId = updated.id;
          store.save();
        }
      } catch (error) {
        console.warn(`Could not edit giveaway message ${giveaway.messageId}: ${error.message}`);
      }
    }
    try {
      const content = winners.length
        ? `🎉 Giveaway ended! Winners: ${winners.map((id) => `<@${id}>`).join(', ')}`
        : '😔 The giveaway ended with no entries. No winner.';
      await channel.send(
        tntPayload(embed, {
          content,
          allowedMentions: { users: winners, parse: [] },
        }),
      );
    } catch (error) {
      console.warn(`Could not announce giveaway ${giveaway.id}: ${error.message}`);
    }
  }

  const winnerText = winners.length
    ? winners.map((id) => `<@${id}>`).join(', ')
    : 'no winner (no entries)';
  return {
    ok: true,
    message: `Giveaway for "${giveaway.prize}" ended. Winner${winners.length === 1 ? '' : 's'}: ${winnerText}.`,
  };
}

export async function rerollGiveaway(client, store, giveawayId, count = 1) {
  const giveaway = store.data.giveaways[giveawayId];
  if (!giveaway) {
    return { ok: false, message: `I could not find a giveaway with id "${giveawayId}".` };
  }
  if (!giveaway.ended) {
    return {
      ok: false,
      message: `The giveaway for "${giveaway.prize}" is still running. End it before a reroll.`,
    };
  }
  if (!giveaway.entries || giveaway.entries.length === 0) {
    return {
      ok: false,
      message: `The giveaway for "${giveaway.prize}" has no entries, so there is nothing to reroll.`,
    };
  }

  const winners = pickWinners(giveaway.entries, count, giveaway.winnerIds ?? []);
  giveaway.rerolls = [...(giveaway.rerolls ?? []), { at: Date.now(), winnerIds: winners }];
  giveaway.winnerIds = winners;
  store.save();

  const channel = await fetchTextChannel(client, giveaway.channelId);
  const embed = baseEmbed(giveaway, {
    ended: true,
    winners,
    guildName: channel?.guild?.name,
    icon: iconFor(channel?.guild, 256),
  });
  if (channel) {
    try {
      await channel.send(
        tntPayload(embed, {
          content: `🔁 Giveaway reroll! New winners: ${winners.map((id) => `<@${id}>`).join(', ')}`,
          allowedMentions: { users: winners, parse: [] },
        }),
      );
    } catch (error) {
      console.warn(`Could not announce giveaway reroll ${giveaway.id}: ${error.message}`);
    }
  }

  return {
    ok: true,
    message: `Giveaway for "${giveaway.prize}" rerolled. New winner${winners.length === 1 ? '' : 's'}: ${winners.map((id) => `<@${id}>`).join(', ')}.`,
  };
}

export async function handleGiveawayButton(interaction, verb, rest, store) {
  if (verb !== 'enter') {
    await interaction.reply({ content: 'Unknown giveaway action.', flags: MessageFlags.Ephemeral });
    return;
  }
  const [giveawayId] = rest;
  const giveaway = store.data.giveaways[giveawayId];
  if (!giveaway || giveaway.guildId !== interaction.guildId) {
    await interaction.reply({
      content: 'This giveaway is no longer active.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  if (giveaway.ended) {
    await interaction.reply({ content: 'This giveaway has ended.', flags: MessageFlags.Ephemeral });
    return;
  }
  if (giveaway.requiredRoleId && !memberHasRole(interaction.member, giveaway.requiredRoleId)) {
    const role = interaction.guild?.roles.cache.get(giveaway.requiredRoleId);
    await interaction.reply({
      content: `You need the ${role ? role.name : 'required'} role to enter this giveaway.`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (!Array.isArray(giveaway.entries)) giveaway.entries = [];
  const index = giveaway.entries.indexOf(interaction.user.id);
  let content;
  if (index === -1) {
    giveaway.entries.push(interaction.user.id);
    content = `🎉 You entered the giveaway for "${giveaway.prize}". Good luck!`;
  } else {
    giveaway.entries.splice(index, 1);
    content = `You left the giveaway for "${giveaway.prize}".`;
  }
  store.save();
  await interaction.reply({
    content,
    flags: MessageFlags.Ephemeral,
    allowedMentions: { parse: [] },
  });
}

/** Re-arms timers for giveaways that were still running before the bot restarted. */
export function resumeGiveaways(client, store) {
  const active = Object.values(store.data.giveaways).filter((giveaway) => !giveaway.ended);
  for (const giveaway of active) schedule(client, store, giveaway);
  return active.length;
}
