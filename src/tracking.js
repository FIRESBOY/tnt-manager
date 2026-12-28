import { ChannelType, Events } from 'discord.js';
import { COLORS, tntEmbed, tntPayload } from './theme.js';

// Member events (join, leave, ban) go to a member/audit log channel only.
// Staff action logs, moderation logs and anti-raid logs are never used here.
const NOT_MEMBER_LOG = ['staff-log', 'mod-log', 'ticket-log', 'anti-raid', 'anti raid'];
const MEMBER_LOG_NAMES = ['member-log', 'member log', 'join-log', 'join log', 'members-log', 'audit-log', 'server-log'];

function logChannel(guild, store) {
  const settings = store?.data?.settings || {};
  if (settings.memberLogChannelId) {
    const chosen = guild.channels.cache.get(settings.memberLogChannelId);
    if (chosen) return chosen;
  }
  const textChannels = [...guild.channels.cache.values()].filter(
    (c) => c.type === ChannelType.GuildText || c.type === ChannelType.GuildAnnouncement,
  );
  const lower = (c) => String(c.name || '').toLowerCase();
  const allowed = (c) => !NOT_MEMBER_LOG.some((part) => lower(c).includes(part));
  return (
    textChannels.find((c) => allowed(c) && MEMBER_LOG_NAMES.some((name) => lower(c).includes(name))) ??
    // A plain "logs" channel is also fine, as long as it is not a staff log.
    textChannels.find((c) => allowed(c) && lower(c) === 'logs') ??
    null
  );
}

async function log(guild, title, description, color) {
  if ((store.data.settings || {}).memberLogs === false) return;
  const channel = logChannel(guild, store);
  if (!channel) return;
  const embed = tntEmbed({ key: 'generic', color }).setTitle(title).setDescription(description);
  await channel.send(tntPayload(embed, { allowedMentions: { parse: [] } })).catch(() => {});
}

let store = null;

export function setupTracking(client, storeArg) {
  store = storeArg;
  const inviteCache = new Map();

  async function cacheInvites(guild) {
    try {
      const invites = await guild.invites.fetch();
      inviteCache.set(guild.id, new Map(invites.map((inv) => [inv.code, inv.uses ?? 0])));
    } catch {
      inviteCache.set(guild.id, new Map());
    }
  }

  client.on(Events.ClientReady, async () => {
    for (const guild of client.guilds.cache.values()) await cacheInvites(guild);
  });

  client.on(Events.GuildMemberAdd, async (member) => {
    if (member.user.bot) return;
    let inviter = null;
    let code = null;
    try {
      const newInvites = await member.guild.invites.fetch();
      const old = inviteCache.get(member.guild.id) || new Map();
      for (const inv of newInvites.values()) {
        if ((inv.uses ?? 0) > (old.get(inv.code) ?? 0)) {
          inviter = inv.inviter ?? null;
          code = inv.code;
          break;
        }
      }
      await cacheInvites(member.guild);
    } catch {}

    store.data.invites[member.id] = {
      guildId: member.guild.id,
      memberTag: member.user.tag,
      inviterId: inviter?.id ?? null,
      inviterTag: inviter?.tag ?? null,
      code,
      at: Date.now(),
    };
    store.save();

    const inviteLine = inviter
      ? `Invited by <@${inviter.id}> (${inviter.tag}) via code \`${code}\`.`
      : 'Invite unknown (vanity or manual add).';
    await log(
      member.guild,
      'Member Joined',
      `<@${member.id}> (${member.user.tag}) joined.\n${inviteLine}\nMembers now: ${member.guild.memberCount}`,
      COLORS.green,
    );
  });

  client.on(Events.GuildMemberRemove, async (member) => {
    if (member.user?.bot) return;
    await log(
      member.guild,
      'Member Left',
      `<@${member.id}> (${member.user?.tag ?? member.id}) left.\nMembers now: ${member.guild.memberCount}`,
      COLORS.red,
    );
  });

  client.on(Events.GuildBanAdd, async (ban) => {
    await log(ban.guild, 'Member Banned', `<@${ban.user.id}> (${ban.user.tag}) was banned.\nReason: ${ban.reason || 'No reason'}`, COLORS.darkRed);
  });

  client.on(Events.GuildBanRemove, async (ban) => {
    await log(ban.guild, 'Member Unbanned', `<@${ban.user.id}> (${ban.user.tag}) was unbanned.`, COLORS.green);
  });

  client.on(Events.InviteCreate, async (invite) => cacheInvites(invite.guild));
  client.on(Events.InviteDelete, async (invite) => cacheInvites(invite.guild));
}