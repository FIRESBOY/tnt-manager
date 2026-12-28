import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  Client,
  ChannelType,
  Events,
  GatewayIntentBits,
  MessageFlags,
  PermissionFlagsBits,
  PermissionsBitField,
} from 'discord.js';
import { config } from './config.js';
import { Store } from './store.js';
import { aiEnabled, buildSnapshot, planWithAI } from './ai.js';
import { planWithoutAI } from './fallback.js';
import { describePlan } from './plan.js';
import { applyActions } from './apply.js';
import { handleTicketButton, handleTicketModal, startTicketCleanup } from './tickets.js';
import { handleGiveawayButton, resumeGiveaways } from './giveaways.js';
import { handleJobButton, startJobRunner } from './jobs.js';
import { handleRecruitButton, handleRecruitModal, startRecruitment } from './recruitment.js';
import { handleStaffButton, handleStaffModal, handleStaffSelect } from './staff.js';
import { runAutoMod, getAutoMod } from './automod.js';
import { isTrapChannel, handleTrapMessage } from './trap.js';
import { memberHasRole } from './utils.js';
import { COLORS, RULE, card, iconFor, note as smallNote, pill, quote, tntEmbed, tntNotice, tntPayload } from './theme.js';
import { syncTntPanels, infoMenuPayload } from './panels.js';
import { restyleChannelNames } from './channels.js';
import { handleJoinButton, startCommunityRecruitment } from './community.js';
import { sendJoinWelcome } from './welcome.js';
import { setupTracking } from './tracking.js';
import { setupRoles } from './roles.js';
import { setupFaq } from './faq.js';
import { startDashboard } from './web.js';
import { sendAnnouncement } from './announce.js';

if (!config.token) {
  console.error('Missing DISCORD_TOKEN. Copy .env.example to .env and fill in your bot token.');
  process.exit(1);
}

const store = new Store(config.dataFile);
const pendingPlans = new Map();

const HELP = [
  'Tell me what to set up. Examples:',
  '• `make a ticket system for support and reports`',
  '• `start a giveaway for Discord Nitro in 1 hour with 2 winners`',
  '• `end giveaway g_abc123` or `reroll giveaway g_abc123`',
].join('\n');

// Member welcome needs the privileged "Server Members Intent". Check the app
// flags first, so the bot still starts when the intent is off in the portal.
async function memberIntentEnabled() {
  try {
    const res = await fetch('https://discord.com/api/v10/applications/@me', {
      headers: { Authorization: `Bot ${config.token}` },
    });
    if (!res.ok) return false;
    const app = await res.json();
    const flags = app.flags ?? 0;
    return Boolean(flags & ((1 << 14) | (1 << 15)));
  } catch {
    return false;
  }
}

const memberWelcomeOn = await memberIntentEnabled();

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    ...(config.messageContentIntent
      ? [GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent]
      : []),
    ...(memberWelcomeOn ? [GatewayIntentBits.GuildMembers] : []),
  ],
});

function canUseBot(member) {
  if (!config.requireManager) return true;
  if (member.permissions?.has(PermissionFlagsBits.ManageGuild)) return true;
  return config.adminRoleIds.some((roleId) => memberHasRole(member, roleId));
}

client.once(Events.ClientReady, (readyClient) => {
  const invitePermissions = new PermissionsBitField([
    PermissionFlagsBits.ViewChannel,
    PermissionFlagsBits.SendMessages,
    PermissionFlagsBits.EmbedLinks,
    PermissionFlagsBits.ReadMessageHistory,
    PermissionFlagsBits.ManageChannels,
    PermissionFlagsBits.ManageRoles,
    PermissionFlagsBits.ManageMessages,
    PermissionFlagsBits.AttachFiles,
    PermissionFlagsBits.KickMembers,
    PermissionFlagsBits.BanMembers,
  ]);
  const inviteUrl = `https://discord.com/oauth2/authorize?client_id=${readyClient.user.id}&scope=bot&permissions=${invitePermissions.bitfield}`;
  console.log(`Logged in as ${readyClient.user.tag}.`);
  console.log(`AI planner: ${aiEnabled() ? `enabled (${config.aiModel} at ${config.aiBaseUrl})` : 'disabled (built-in parser only)'}`);
  if (config.guildId) console.log(`Listening only in guild ${config.guildId}.`);
  console.log(`Invite link with the needed permissions:\n${inviteUrl}`);
  const active = resumeGiveaways(client, store);
  if (active > 0) console.log(`Re-armed ${active} running giveaway(s).`);
  console.log(`Chat job inbox: ${config.jobsDir}/inbox (checked every ${config.jobPollMs} ms).`);
  if (!config.messageContentIntent) {
    console.log('In-Discord prompts are off. Enable "Message Content Intent" in the Discord Developer Portal and set MESSAGE_CONTENT_INTENT=true to turn them on.');
  }
  console.log(
    memberWelcomeOn
      ? 'Member welcome: on. New members get a welcome message.'
      : 'Member welcome: off. Turn on "Server Members Intent" in the Discord Developer Portal (Bot > Privileged Gateway Intents), then restart the bot.',
  );
  console.log(
    client.guilds.cache.size
      ? `Servers: ${[...client.guilds.cache.values()].map((guild) => guild.name).join(', ')}`
      : 'The bot is not in any server yet. Use the invite link above.',
  );
  startJobRunner(client, store);
  startRecruitment(client, store);
  startTicketCleanup(client, store);
  startCommunityRecruitment(client, store);
  setupTracking(client, store);
  setupRoles(client, store);
  setupFaq(client);
  // Scheduled announcements runner.
  setInterval(async () => {
    try {
      const now = Date.now();
      const due = (store.data.scheduled || []).filter((s) => s.when <= now);
      if (!due.length) return;
      store.data.scheduled = (store.data.scheduled || []).filter((s) => s.when > now);
      store.save();
      for (const job of due) {
        try {
          await sendAnnouncement(client, job);
        } catch (e) { console.error('Scheduled announce failed:', e.message); }
      }
    } catch (e) { console.error('Scheduler failed:', e.message); }
  }, 30000);
  // Startup sync only updates existing panels. It never posts a panel again.
  // New panels are posted from the web dashboard.
  // One-time rename of old channel names (⌁・name) to the emoji style (👋・name).
  restyleChannelNames(readyClient)
    .then((lines) => {
      const renamed = lines.filter((line) => line.startsWith('renamed '));
      if (renamed.length) console.log(`Channel names updated: ${renamed.length} renamed.`);
      for (const line of lines.filter((item) => item.startsWith('error ') || item.startsWith('skip '))) {
        console.warn(`Channel rename: ${line}`);
      }
    })
    .catch((error) => console.warn('Channel rename failed:', error.message))
    .then(() => syncTntPanels(client, store, { postMissing: false }))
    .then((lines) => {
      const updated = lines.filter((line) => line.startsWith('updated '));
      const posted = lines.filter((line) => line.startsWith('posted '));
      if (updated.length || posted.length) {
        console.log(`TNT panels ready: ${updated.length} updated, ${posted.length} posted.`);
      }
      for (const line of lines.filter((item) => item.startsWith('error '))) {
        console.warn(`Panel sync: ${line}`);
      }
    })
    .catch((error) => console.warn('Panel sync failed:', error.message));
  // Web dashboard. It runs in this same process and listens on WEB_PORT.
  startDashboard(client, store);
});

client.on(Events.GuildMemberAdd, async (member) => {
  if (member.user.bot) return;
  if (config.guildId && member.guild.id !== config.guildId) return;
  // Anti-raid detection
  try {
    const cfg = getAutoMod(store);
    if (cfg.raidEnabled) {
      const now = Date.now();
      const tracker = (cfg.raidTracker || []).filter((t) => now - t < (cfg.raidWindowMs || 15000));
      tracker.push(now);
      cfg.raidTracker = tracker;
      store.save();
      if (tracker.length >= (cfg.raidThreshold || 6)) {
        for (const ch of member.guild.channels.cache.values()) {
          if (ch.type === ChannelType.GuildText || ch.type === ChannelType.GuildAnnouncement) {
            try { await ch.permissionOverwrites.edit(member.guild.roles.everyone, { SendMessages: false }); } catch {}
          }
        }
        const staffChannel = member.guild.channels.cache.find((c) => (c.type === ChannelType.GuildText || c.type === ChannelType.GuildAnnouncement) && c.name.includes('staff-operation'));
        if (staffChannel) {
          await staffChannel.send({ content: `🚨 Anti-raid triggered: ${tracker.length} joins in ${Math.round((cfg.raidWindowMs || 15000) / 1000)}s. Public channels locked. Ping @TNT・Staff.`, allowedMentions: { parse: [] } }).catch(() => {});
        }
        cfg.raidTracker = [];
        store.save();
      }
    }
  } catch (e) { console.error('Anti-raid failed:', e.message); }
  const sent = await sendJoinWelcome(member, store);
  if (sent) console.log(`Welcome message sent for ${member.user.tag}.`);
});

client.on(Events.MessageCreate, async (message) => {
  let prompt = null;
  try {
    if (!message.inGuild() || message.author.bot) return;

    // Anti-raid trap: any message in a trap channel is deleted and the author is kicked.
    // Runs in every server the bot is in, even when GUILD_ID limits other features.
    try {
      if ((store.data.settings || {}).trapEnabled !== false && isTrapChannel(message.channel)) {
        const handled = await handleTrapMessage(message, store, client);
        if (handled) return;
      }
    } catch (error) {
      console.error('Trap failed:', error.message);
    }

    if (config.guildId && message.guildId !== config.guildId) return;

    // AutoMod: remove links in public channels.
    try {
      const handled = await runAutoMod(message, store);
      if (handled) return;
    } catch (error) {
      console.error('AutoMod failed:', error.message);
    }

    const me = client.user;
    for (const tag of [`<@${me.id}>`, `<@!${me.id}>`]) {
      if (message.content.startsWith(tag)) {
        prompt = message.content.slice(tag.length);
        break;
      }
    }
    if (prompt === null && message.content.toLowerCase().startsWith(config.prefix.toLowerCase())) {
      prompt = message.content.slice(config.prefix.length);
    }
    if (prompt === null) return;
    prompt = prompt.trim();

    if (config.allowedChannelIds.length && !config.allowedChannelIds.includes(message.channelId)) {
      return;
    }

    const member = message.member;
    if (!member) return;
    if (!canUseBot(member)) {
      await message.reply({
        content: 'You need the "Manage Server" permission or an allowed role to use this bot.',
        allowedMentions: { parse: [] },
      });
      return;
    }
    if (!prompt) {
      await message.reply({ content: HELP, allowedMentions: { parse: [] } });
      return;
    }

    const snapshot = buildSnapshot(message.guild, message.channel, store);
    let plan;
    if (aiEnabled()) {
      try {
        plan = await planWithAI(prompt, snapshot);
      } catch (error) {
        console.error('AI planning failed:', error.message);
        await message.reply({
          content: `⚠️ The AI could not make a plan: ${error.message}`,
          allowedMentions: { parse: [] },
        });
        return;
      }
    } else {
      plan = planWithoutAI(prompt, snapshot);
      if (!plan) {
        await message.reply({
          content: [
            'No AI key is set, so I only understand simple requests.',
            HELP,
            'Set `AI_API_KEY` in `.env` to let an AI understand any request.',
          ].join('\n'),
          allowedMentions: { parse: [] },
        });
        return;
      }
    }

    if (plan.actions.length === 0) {
      await message.reply({
        content: plan.reply || 'I could not turn that into a plan. Try to say exactly what you want.',
        allowedMentions: { parse: [] },
      });
      return;
    }

    const lines = describePlan(plan)
      .map((line, index) => `**${String(index + 1).padStart(2, '0')}** · ${line}`)
      .join('\n');
    const embed = tntEmbed({
      color: COLORS.blue,
      key: 'plan preview',
    })
      .setDescription(
        [
          `${pill('plan preview')}  **Plan Preview**`,
          '',
          plan.reply ? quote(plan.reply) : '',
          plan.reply ? '' : '',
          RULE,
          '**✦ What I will do**',
          lines,
          '',
          smallNote('Nothing changes until you press Confirm. This plan expires in 10 minutes.'),
        ]
          .filter(Boolean)
          .join('\n')
          .slice(0, 4096),
      );

    const planId = store.newId('p');
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`plan:confirm:${planId}`)
        .setLabel('Confirm')
        .setEmoji('✅')
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId(`plan:cancel:${planId}`)
        .setLabel('Cancel')
        .setEmoji('✖️')
        .setStyle(ButtonStyle.Secondary),
    );

    const preview = await message.reply(
      tntPayload(embed, {
        components: [row],
        allowedMentions: { parse: [] },
      }),
    );

    pendingPlans.set(planId, {
      userId: message.author.id,
      plan,
      channelId: preview.channelId,
      messageId: preview.id,
      currentChannelId: message.channelId,
      expiresAt: Date.now() + config.planTtlMs,
    });
  } catch (error) {
    console.error('Message handling failed:', error);
    if (prompt !== null) {
      await message
        .reply({ content: `⚠️ Something went wrong: ${error.message}`, allowedMentions: { parse: [] } })
        .catch(() => {});
    }
  }
});

async function handlePlanButton(interaction, verb, planId) {
  const pending = pendingPlans.get(planId);
  if (!pending) {
    await interaction.reply({
      content: 'This plan is no longer active. Ask me again.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  if (interaction.user.id !== pending.userId) {
    await interaction.reply({
      content: 'Only the person who asked for this plan can confirm or cancel it.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  if (Date.now() > pending.expiresAt) {
    pendingPlans.delete(planId);
    await interaction.update(tntNotice('⌛ This plan expired. Ask me again.')).catch(() => {});
    return;
  }
  if (verb === 'cancel') {
    pendingPlans.delete(planId);
    await interaction.update(tntNotice('❌ Plan cancelled. Nothing changed in the server.'));
    return;
  }
  if (verb !== 'confirm') {
    await interaction.reply({ content: 'Unknown plan action.', flags: MessageFlags.Ephemeral });
    return;
  }
  if (!canUseBot(interaction.member)) {
    await interaction.reply({
      content: 'You no longer have permission to apply this plan.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  pendingPlans.delete(planId);
  await interaction.deferUpdate();

  const guild = interaction.guild;
  const currentChannel = guild.channels.cache.get(pending.currentChannelId) ?? interaction.channel;
  const results = await applyActions({
    guild,
    currentChannel,
    member: interaction.member,
    plan: pending.plan,
    store,
    client,
  });

  const hasWarning = results.some((line) => line.startsWith('⚠️'));
  const embed = tntEmbed({
    color: hasWarning ? COLORS.orange : COLORS.green,
    key: 'plan applied',
  })
    .setDescription(
      [
        `${pill(hasWarning ? 'warnings' : 'done')}  **${hasWarning ? 'Plan Applied With Warnings' : 'Plan Applied'}**`,
        '',
        pending.plan.reply ? quote(pending.plan.reply) : '',
        pending.plan.reply ? '' : '',
        RULE,
        '**✦ Results**',
        results.map((line, index) => `**${String(index + 1).padStart(2, '0')}** · ${line}`).join('\n'),
      ]
        .filter(Boolean)
        .join('\n')
        .slice(0, 4096),
    );

  await interaction.editReply(tntPayload(embed, { allowedMentions: { parse: [] }, dismiss: true }));
}

client.on(Events.InteractionCreate, async (interaction) => {
  if (interaction.isModalSubmit()) {
    if (interaction.customId.startsWith('tnt:')) {
      await handleRecruitModal(interaction, store, client).catch((error) => console.error('Modal failed:', error));
    } else if (interaction.customId.startsWith('staff:')) {
      await handleStaffModal(interaction, store, client).catch((error) => console.error('Staff modal failed:', error));
    } else if (interaction.customId.startsWith('ticket:')) {
      await handleTicketModal(interaction, store, client).catch((error) => console.error('Ticket modal failed:', error));
    }
    return;
  }
  if (interaction.isUserSelectMenu() || interaction.isStringSelectMenu()) {
    if (interaction.isStringSelectMenu() && interaction.customId === 'tnt:info') {
      try {
        await interaction.reply(infoMenuPayload(interaction.guild, interaction.values[0]));
      } catch (error) {
        console.error('Info menu failed:', error);
        const payload = { content: `⚠️ Something went wrong: ${error.message}`, flags: MessageFlags.Ephemeral };
        if (interaction.deferred || interaction.replied) await interaction.followUp(payload).catch(() => {});
        else await interaction.reply(payload).catch(() => {});
      }
      return;
    }
    if (interaction.customId.startsWith('staff:')) {
      try {
        await handleStaffSelect(interaction, store, client);
      } catch (error) {
        console.error('Staff select failed:', error);
        const payload = {
          content: `⚠️ Something went wrong: ${error.message}`,
          flags: MessageFlags.Ephemeral,
        };
        if (interaction.deferred || interaction.replied) {
          await interaction.followUp(payload).catch(() => {});
        } else {
          await interaction.reply(payload).catch(() => {});
        }
      }
    }
    return;
  }
  if (!interaction.isButton()) return;
  console.log('BUTTON CLICK:', interaction.customId, 'by', interaction.user?.id);
  try {
    if (interaction.customId === 'tnt:dismiss') {
      try { await interaction.deferUpdate(); } catch {}
      try { await interaction.message.delete(); } catch { try { await interaction.deleteReply(); } catch {} }
      return;
    }
    if (interaction.customId.startsWith('join:')) {
      await handleJoinButton(interaction, store, client);
      return;
    }
    if (interaction.customId.startsWith('tnt:')) {
      await handleRecruitButton(interaction, store, client);
      return;
    }
    if (interaction.customId.startsWith('staff:')) {
      await handleStaffButton(interaction, store, client);
      return;
    }
    const [group, verb, ...rest] = interaction.customId.split(':');
    if (group === 'plan') {
      await handlePlanButton(interaction, verb, rest[0]);
    } else if (group === 'ticket') {
      await handleTicketButton(interaction, verb, rest, store, client);
    } else if (group === 'giveaway') {
      await handleGiveawayButton(interaction, verb, rest, store);
    } else if (group === 'job') {
      await handleJobButton(interaction, verb, rest, store, client);
    }
  } catch (error) {
    console.error('Interaction failed:', error?.stack || error);
    const payload = {
      content: `⚠️ Something went wrong: ${error.message}`,
      flags: MessageFlags.Ephemeral,
    };
    if (interaction.deferred || interaction.replied) {
      await interaction.followUp(payload).catch(() => {});
    } else {
      await interaction.reply(payload).catch(() => {});
    }
  }
});

// Expire old plan previews and remove their buttons.
setInterval(async () => {
  for (const [planId, pending] of pendingPlans) {
    if (Date.now() <= pending.expiresAt) continue;
    pendingPlans.delete(planId);
    try {
      const channel = await client.channels.fetch(pending.channelId);
      const message = await channel.messages.fetch(pending.messageId);
      await message.edit(tntNotice('⌛ This plan expired. Ask me again.'));
    } catch {
      // The message or channel is gone. Nothing to clean up.
    }
  }
}, 60_000);

await client.login(config.token);
