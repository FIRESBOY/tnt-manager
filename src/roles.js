import { Events } from 'discord.js';

/**
 * Roles Configuration and Verification settings.
 * Saved per server in data/state.json:
 * - roleConfig: join roles (given when a member joins) and role connections
 *   ("when a member gets role A, also give role B").
 * - verification: the verify panel text, button and the role given on verify.
 */

export const VERIFY_STYLES = ['green', 'blue', 'grey', 'red'];

export const DEFAULT_VERIFY = {
  enabled: true,
  roleId: null,
  channelId: null,
  title: '✅ Verification',
  description: [
    '> 🛡️ **Verify to unlock the server.**',
    '',
    '> ✅ Press the button below. The bot gives you your member role and opens all TNT channels, including **📝・apply-for-tnt**.',
    '',
    '> 💬 If the button does not work, ask a staff member.',
  ].join('\n'),
  color: '',
  buttonLabel: 'Verify',
  buttonEmoji: '✅',
  buttonStyle: 'green',
  linkButtons: [],
  successMessage: '',
};

export const DEFAULT_ROLE_CONFIG = {
  joinRolesEnabled: false,
  joinRoleIds: [],
  connectionsEnabled: false,
  connections: [],
};

export function getRoleConfig(store, guildId) {
  const saved = store?.data?.roleConfig?.[guildId] || {};
  const connections = Array.isArray(saved.connections)
    ? saved.connections
        .filter((item) => item && item.fromRoleId && item.toRoleId && item.fromRoleId !== item.toRoleId)
        .map((item) => ({
          fromRoleId: String(item.fromRoleId),
          toRoleId: String(item.toRoleId),
          removeOnLoss: Boolean(item.removeOnLoss),
        }))
    : [];
  return {
    joinRolesEnabled: saved.joinRolesEnabled === true,
    joinRoleIds: Array.isArray(saved.joinRoleIds) ? saved.joinRoleIds.map(String) : [],
    connectionsEnabled: saved.connectionsEnabled === true,
    connections,
  };
}

export function getVerification(store, guildId) {
  const saved = store?.data?.verification?.[guildId] || {};
  const text = (key) => (saved[key] === undefined || saved[key] === null ? DEFAULT_VERIFY[key] : String(saved[key]));
  return {
    enabled: saved.enabled !== false,
    roleId: saved.roleId ? String(saved.roleId) : null,
    channelId: saved.channelId ? String(saved.channelId) : null,
    title: text('title'),
    description: text('description'),
    color: text('color'),
    buttonLabel: text('buttonLabel').trim() || DEFAULT_VERIFY.buttonLabel,
    buttonEmoji: text('buttonEmoji'),
    buttonStyle: VERIFY_STYLES.includes(saved.buttonStyle) ? saved.buttonStyle : DEFAULT_VERIFY.buttonStyle,
    linkButtons: Array.isArray(saved.linkButtons) ? saved.linkButtons : [],
    successMessage: text('successMessage'),
  };
}

/** The role given when a member presses Verify. Falls back to TNT・Applicant. */
export function verificationRole(guild, cfg) {
  if (cfg?.roleId) {
    const role = guild.roles.cache.get(cfg.roleId);
    if (role) return role;
  }
  return guild.roles.cache.find((role) => role.name === 'TNT・Applicant') ?? null;
}

export function setupRoles(client, store) {
  const busy = new Set();

  // Join roles: give the chosen roles when a new member joins.
  client.on(Events.GuildMemberAdd, async (member) => {
    if (member.user?.bot) return;
    const guild = member.guild;
    const cfg = getRoleConfig(store, guild.id);
    if (!cfg.joinRolesEnabled || !cfg.joinRoleIds.length) return;
    const roleIds = [...new Set(cfg.joinRoleIds)].filter(
      (id) => guild.roles.cache.has(id) && !member.roles.cache.has(id),
    );
    if (!roleIds.length) return;
    try {
      await member.roles.add(roleIds, 'Join role (TNT web dashboard)');
      console.log(`Join role: gave ${roleIds.length} role(s) to ${member.user.tag}.`);
    } catch (error) {
      console.warn(`Join role failed for ${member.user?.tag}: ${error.message}`);
    }
  });

  // Role connections: when a member gets role A, also give role B.
  client.on(Events.GuildMemberUpdate, async (oldMember, newMember) => {
    const guild = newMember.guild;
    const cfg = getRoleConfig(store, guild.id);
    if (!cfg.connectionsEnabled || !cfg.connections.length) return;
    const key = `${guild.id}:${newMember.id}`;
    if (busy.has(key)) return;
    const before = oldMember.roles?.cache;
    const after = newMember.roles?.cache;
    if (!before || !after) return;
    const added = new Set([...after.keys()].filter((id) => !before.has(id)));
    const removed = new Set([...before.keys()].filter((id) => !after.has(id)));
    if (!added.size && !removed.size) return;
    const toAdd = new Set();
    const toRemove = new Set();
    for (const link of cfg.connections) {
      if (added.has(link.fromRoleId) && !after.has(link.toRoleId)) toAdd.add(link.toRoleId);
      if (link.removeOnLoss && removed.has(link.fromRoleId) && after.has(link.toRoleId)) toRemove.add(link.toRoleId);
    }
    for (const id of toAdd) toRemove.delete(id);
    const addIds = [...toAdd].filter((id) => guild.roles.cache.has(id));
    const removeIds = [...toRemove].filter((id) => guild.roles.cache.has(id));
    if (!addIds.length && !removeIds.length) return;
    busy.add(key);
    try {
      if (addIds.length) await newMember.roles.add(addIds, 'Role connection (TNT web dashboard)');
      if (removeIds.length) await newMember.roles.remove(removeIds, 'Role connection (TNT web dashboard)');
      console.log(`Role connection: ${newMember.user?.tag} +${addIds.length} -${removeIds.length} role(s).`);
    } catch (error) {
      console.warn(`Role connection failed for ${newMember.user?.tag}: ${error.message}`);
    } finally {
      busy.delete(key);
    }
  });
}
