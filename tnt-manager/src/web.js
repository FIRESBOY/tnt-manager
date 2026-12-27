import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ChannelType } from 'discord.js';
import { config } from './config.js';
import { COLORS } from './theme.js';
import { buildPanels, panelText, syncTntPanels, customPanelKey } from './panels.js';
import { getAutoMod } from './automod.js';
import { startGiveaway, endGiveaway, rerollGiveaway } from './giveaways.js';
import { createTicketSystem } from './tickets.js';
import { ensureTrapChannel } from './trap.js';
import { announcementPayload } from './announce.js';
import { getRoleConfig, getVerification } from './roles.js';

/**
 * TNT web dashboard.
 * Runs inside the bot process, so it can read the bot cache and post to
 * Discord at once. It has no extra packages: only node:http and discord.js.
 * Login: password from DASHBOARD_PASSWORD. Then pick a Discord server.
 */

const INDEX_FILE = fileURLToPath(new URL('../web/index.html', import.meta.url));
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_BODY_BYTES = 1_000_000;

function hashText(value) {
  return crypto.createHash('sha256').update(String(value)).digest();
}

function safeEqual(a, b) {
  const ha = hashText(a);
  const hb = hashText(b);
  return crypto.timingSafeEqual(ha, hb);
}

function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    out[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return out;
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('Request body is too large.'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('Bad JSON body.'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, data, headers = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(body);
}

function str(value, max = 4000) {
  return String(value ?? '').slice(0, max);
}

function trimmed(value, max = 4000) {
  return str(value, max).trim();
}

function isTextType(type) {
  return type === ChannelType.GuildText || type === ChannelType.GuildAnnouncement;
}

function colorToHex(color) {
  if (typeof color !== 'number' || !Number.isFinite(color)) return '#1e2129';
  return `#${(color >>> 0).toString(16).padStart(6, '0').slice(-6)}`;
}

function listPanels(client, store, guild) {
  if (!store.data.panels) store.data.panels = {};
  const items = buildPanels(guild, store);
  return items.map((item) => {
    const text = panelText(item.payload);
    const record = store.data.panels[`${guild.id}:${item.key}`] || null;
    const channel = item.channelId ? guild.channels.cache.get(item.channelId) : null;
    const posted = Boolean(record?.messageId && item.channelId && record.channelId === item.channelId);
    return {
      key: item.key,
      builtin: item.builtin !== false,
      customId: item.customId ?? null,
      title: text.title,
      description: text.description,
      color: colorToHex(text.color),
      channelId: item.channelId ?? null,
      channelName: channel ? channel.name : null,
      defaultChannelName: item.channel ?? null,
      messageId: posted ? record.messageId : null,
      link: posted ? `https://discord.com/channels/${guild.id}/${item.channelId}/${record.messageId}` : null,
      posted,
      override: item.override ?? null,
    };
  });
}

function publicCustomPanels(store, guild) {
  return (store.data.customPanels?.[guild.id] || []).map((panel) => ({
    ...panel,
    key: customPanelKey(panel.id),
  }));
}

export function createDashboardServer({ client, store }) {
  const sessions = new Map();
  const loginFails = new Map();
  let indexHtml = null;
  try {
    indexHtml = fs.readFileSync(INDEX_FILE, 'utf8');
  } catch (error) {
    console.warn(`Web dashboard page is missing (${INDEX_FILE}): ${error.message}`);
  }

  function authed(req) {
    const token = parseCookies(req).tnt_dash;
    if (!token) return false;
    const expires = sessions.get(token);
    if (!expires) return false;
    if (Date.now() > expires) {
      sessions.delete(token);
      return false;
    }
    return true;
  }

  function guildOf(gid) {
    return client.guilds.cache.get(gid) ?? null;
  }

  function textChannels(guild) {
    return [...guild.channels.cache.values()]
      .filter((channel) => isTextType(channel.type))
      .sort((a, b) => (a.rawPosition ?? 0) - (b.rawPosition ?? 0));
  }

  function channelInfo(guild) {
    return textChannels(guild).map((channel) => ({
      id: channel.id,
      name: channel.name,
      type: channel.type,
      categoryId: channel.parentId ?? null,
      categoryName: channel.parent?.name ?? null,
    }));
  }

  function optionsFor(guild) {
    return {
      channels: channelInfo(guild),
      categories: [...guild.channels.cache.values()]
        .filter((channel) => channel.type === ChannelType.GuildCategory)
        .sort((a, b) => (a.rawPosition ?? 0) - (b.rawPosition ?? 0))
        .map((channel) => ({ id: channel.id, name: channel.name })),
      roles: [...guild.roles.cache.values()]
        .filter((role) => role.id !== guild.id)
        .sort((a, b) => b.position - a.position)
        .map((role) => ({ id: role.id, name: role.name, color: colorToHex(role.color) })),
    };
  }

  function guildsList() {
    return [...client.guilds.cache.values()].map((guild) => ({
      id: guild.id,
      name: guild.name,
      icon: guild.iconURL({ size: 128 }) ?? null,
      members: guild.memberCount,
      ownerId: guild.ownerId ?? null,
    }));
  }

  function ticketData(guild) {
    const systems = Object.values(store.data.ticketSystems || {})
      .filter((system) => system.guildId === guild.id)
      .map((system) => ({
        id: system.id,
        channelId: system.panelChannelId,
        channelName: guild.channels.cache.get(system.panelChannelId)?.name ?? null,
        categoryName: system.categoryName,
        staffRoleName: system.staffRoleName,
        types: system.types ?? [],
        link: system.panelChannelId && system.panelMessageId
          ? `https://discord.com/channels/${guild.id}/${system.panelChannelId}/${system.panelMessageId}`
          : null,
        createdAt: system.createdAt ?? null,
      }));
    const tickets = Object.entries(store.data.tickets || {})
      .filter(([, ticket]) => ticket.guildId === guild.id)
      .map(([channelId, ticket]) => ({
        channelId,
        channelName: guild.channels.cache.get(channelId)?.name ?? null,
        userId: ticket.userId,
        type: ticket.type,
        openedAt: ticket.openedAt ?? null,
        link: `https://discord.com/channels/${guild.id}/${channelId}`,
      }))
      .sort((a, b) => (b.openedAt ?? 0) - (a.openedAt ?? 0));
    return { systems, tickets };
  }

  function giveawayData(guild) {
    return Object.values(store.data.giveaways || {})
      .filter((giveaway) => giveaway.guildId === guild.id)
      .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))
      .map((giveaway) => ({
        id: giveaway.id,
        prize: giveaway.prize,
        winners: giveaway.winners,
        channelId: giveaway.channelId,
        channelName: guild.channels.cache.get(giveaway.channelId)?.name ?? null,
        endsAt: giveaway.endsAt,
        ended: Boolean(giveaway.ended),
        endedAt: giveaway.endedAt ?? null,
        entries: (giveaway.entries || []).length,
        winnerIds: giveaway.winnerIds ?? [],
        requiredRoleId: giveaway.requiredRoleId ?? null,
        link: giveaway.messageId
          ? `https://discord.com/channels/${guild.id}/${giveaway.channelId}/${giveaway.messageId}`
          : null,
      }));
  }

  function publicAutoMod(storeArg) {
    const cfg = getAutoMod(storeArg);
    return {
      enabled: cfg.enabled,
      deleteLinks: cfg.deleteLinks,
      punishment: cfg.punishment,
      timeoutMinutes: Math.round((cfg.timeoutMs || 600000) / 60000),
      wordFilter: cfg.wordFilter || [],
      spamEnabled: cfg.spamEnabled,
      spamThreshold: cfg.spamThreshold,
      spamWindowSeconds: Math.round((cfg.spamWindowMs || 10000) / 1000),
      raidEnabled: cfg.raidEnabled,
      raidThreshold: cfg.raidThreshold,
      raidWindowSeconds: Math.round((cfg.raidWindowMs || 15000) / 1000),
      exemptChannels: cfg.exemptChannels || [],
      exemptRoles: cfg.exemptRoles || [],
      mutedRoleId: cfg.mutedRoleId ?? null,
      staffPingRoleId: cfg.staffPingRoleId ?? null,
      recent: (cfg.recent || []).slice(0, 25),
    };
  }

  function publicSettings(storeArg, guild) {
    const s = storeArg.data.settings || {};
    return {
      welcomeEnabled: s.welcomeEnabled !== false,
      welcomeChannelId: s.welcomeChannelId ?? null,
      memberLogs: s.memberLogs !== false,
      memberLogChannelId: s.memberLogChannelId ?? null,
      trapEnabled: s.trapEnabled !== false,
      guildId: guild.id,
    };
  }

  function publicRoleConfig(guild) {
    const cfg = getRoleConfig(store, guild.id);
    const roleName = (id) => guild.roles.cache.get(id)?.name ?? null;
    return {
      joinRolesEnabled: cfg.joinRolesEnabled,
      joinRoleIds: cfg.joinRoleIds.filter((id) => guild.roles.cache.has(id)),
      connectionsEnabled: cfg.connectionsEnabled,
      connections: cfg.connections
        .filter((link) => guild.roles.cache.has(link.fromRoleId) && guild.roles.cache.has(link.toRoleId))
        .map((link) => ({
          ...link,
          fromRoleName: roleName(link.fromRoleId),
          toRoleName: roleName(link.toRoleId),
        })),
    };
  }

  function publicVerification(guild) {
    const cfg = getVerification(store, guild.id);
    const panel = listPanels(client, store, guild).find((item) => item.key === 'verify') || null;
    const role =
      (cfg.roleId ? guild.roles.cache.get(cfg.roleId) : null) ??
      guild.roles.cache.find((item) => item.name === 'TNT・Applicant') ??
      null;
    return {
      ...cfg,
      roleName: role ? role.name : null,
      panel: panel
        ? {
            posted: panel.posted,
            link: panel.link,
            channelId: panel.channelId,
            channelName: panel.channelName,
          }
        : null,
    };
  }

  function panelOverride(guild, key) {
    if (!store.data.panelOverrides) store.data.panelOverrides = {};
    return store.data.panelOverrides[guild.id]?.[key] ?? null;
  }

  async function inviteData(guild) {
    const memberName = (id) => {
      if (!id) return null;
      const member = guild.members.cache.get(id);
      return member ? (member.displayName || member.user?.tag || member.user?.username || null) : null;
    };
    const entries = Object.entries(store.data.invites || {})
      .filter(([, record]) => record && record.guildId === guild.id)
      .map(([memberId, record]) => ({
        memberId,
        memberTag: record.memberTag ?? null,
        memberName: memberName(memberId),
        inviterId: record.inviterId ?? null,
        inviterTag: record.inviterTag ?? null,
        inviterName: memberName(record.inviterId),
        code: record.code ?? null,
        at: record.at ?? null,
      }))
      .sort((a, b) => (b.at ?? 0) - (a.at ?? 0));

    const now = Date.now();
    const weekAgo = now - 7 * 24 * 60 * 60 * 1000;
    const monthAgo = now - 30 * 24 * 60 * 60 * 1000;
    const leaders = new Map();
    let known = 0;
    let unknown = 0;
    for (const entry of entries) {
      if (!entry.inviterId) {
        unknown += 1;
        continue;
      }
      known += 1;
      const row = leaders.get(entry.inviterId) || {
        inviterId: entry.inviterId,
        inviterTag: entry.inviterTag || null,
        inviterName: entry.inviterName || null,
        total: 0,
        last7Days: 0,
        last30Days: 0,
        lastAt: 0,
        codes: [],
      };
      row.total += 1;
      if ((entry.at ?? 0) >= weekAgo) row.last7Days += 1;
      if ((entry.at ?? 0) >= monthAgo) row.last30Days += 1;
      if ((entry.at ?? 0) > row.lastAt) row.lastAt = entry.at ?? 0;
      if (entry.code && !row.codes.includes(entry.code)) row.codes.push(entry.code);
      if (!row.inviterTag && entry.inviterTag) row.inviterTag = entry.inviterTag;
      if (!row.inviterName && entry.inviterName) row.inviterName = entry.inviterName;
      leaders.set(entry.inviterId, row);
    }
    const leaderboard = [...leaders.values()]
      .map((row) => ({ ...row, codes: row.codes.slice(0, 10) }))
      .sort((a, b) => b.total - a.total || b.last7Days - a.last7Days || a.inviterId.localeCompare(b.inviterId));

    let liveInvites = [];
    let liveError = null;
    try {
      const invites = await guild.invites.fetch();
      liveInvites = [...invites.values()]
        .map((invite) => ({
          code: invite.code,
          url: `https://discord.gg/${invite.code}`,
          channelId: invite.channel?.id ?? invite.channelId ?? null,
          channelName:
            invite.channel?.name ??
            (invite.channelId ? guild.channels.cache.get(invite.channelId)?.name ?? null : null),
          inviterId: invite.inviter?.id ?? null,
          inviterTag: invite.inviter?.tag ?? null,
          uses: invite.uses ?? 0,
          maxUses: invite.maxUses ?? 0,
          temporary: Boolean(invite.temporary),
          expiresAt: invite.expiresTimestamp ?? null,
        }))
        .sort((a, b) => (b.uses ?? 0) - (a.uses ?? 0));
    } catch (error) {
      liveError = error?.message || 'Could not read server invites.';
    }

    return {
      entries,
      leaderboard,
      liveInvites,
      liveError,
      totals: {
        tracked: entries.length,
        known,
        unknown,
        activeInvites: liveInvites.length,
      },
    };
  }

  async function handle(req, res, url) {
    const parts = url.pathname.split('/').filter(Boolean).map((part) => decodeURIComponent(part));
    const method = req.method || 'GET';

    // ---------- public routes ----------
    if (parts[0] !== 'api') {
      if (method !== 'GET') return sendJson(res, 405, { error: 'Method not allowed.' });
      if (!indexHtml) return sendJson(res, 500, { error: 'Dashboard page is missing on the host.' });
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(indexHtml);
      return;
    }

    if (parts[1] === 'session' && method === 'GET') {
      return sendJson(res, 200, {
        authed: authed(req),
        passwordSet: Boolean(config.dashboardPassword),
      });
    }

    if (parts[1] === 'login' && method === 'POST') {
      if (!config.dashboardPassword) {
        return sendJson(res, 503, {
          error: 'DASHBOARD_PASSWORD is not set. Add it in the host environment variables, then restart the bot.',
        });
      }
      const ip = req.socket.remoteAddress || 'unknown';
      const fail = loginFails.get(ip) || { count: 0, until: 0 };
      if (fail.until > Date.now()) {
        return sendJson(res, 429, { error: 'Too many wrong passwords. Wait a few minutes and try again.' });
      }
      const body = await readJson(req);
      if (!safeEqual(body.password ?? '', config.dashboardPassword)) {
        fail.count += 1;
        if (fail.count >= 8) {
          fail.count = 0;
          fail.until = Date.now() + 5 * 60 * 1000;
        }
        loginFails.set(ip, fail);
        return sendJson(res, 401, { error: 'Wrong password.' });
      }
      loginFails.delete(ip);
      const token = crypto.randomBytes(32).toString('hex');
      sessions.set(token, Date.now() + SESSION_TTL_MS);
      return sendJson(
        res,
        200,
        { ok: true },
        { 'Set-Cookie': `tnt_dash=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_TTL_MS / 1000}` },
      );
    }

    if (parts[1] === 'logout' && method === 'POST') {
      const token = parseCookies(req).tnt_dash;
      if (token) sessions.delete(token);
      return sendJson(res, 200, { ok: true }, { 'Set-Cookie': 'tnt_dash=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0' });
    }

    // ---------- everything below needs login ----------
    if (!authed(req)) return sendJson(res, 401, { error: 'Please log in.' });

    if (parts[1] === 'guilds' && method === 'GET') {
      return sendJson(res, 200, { guilds: guildsList() });
    }

    if (parts[1] !== 'guild' || !parts[2]) return sendJson(res, 404, { error: 'Not found.' });
    const guild = guildOf(parts[2]);
    if (!guild) return sendJson(res, 404, { error: 'Server not found. The bot is not in this server.' });
    const rest = parts.slice(3);
    const action = rest[0] || '';
    const sub = rest[1] || '';
    const sub2 = rest[2] || '';
    const body = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) ? await readJson(req) : {};

    // ---------- overview ----------
    if (action === '' && method === 'GET') {
      const panels = listPanels(client, store, guild);
      const apps = Object.values(store.data.recruitment?.applications || {}).filter((a) => a.guildId === guild.id);
      const byStatus = {};
      for (const app of apps) byStatus[app.status] = (byStatus[app.status] || 0) + 1;
      const cooldowns = Object.values(store.data.recruitment?.cooldowns || {}).filter(
        (c) => c && c.guildId === guild.id && c.expiresAt > Date.now(),
      );
      return sendJson(res, 200, {
        guild: {
          id: guild.id,
          name: guild.name,
          icon: guild.iconURL({ size: 256 }) ?? null,
          members: guild.memberCount,
          ownerId: guild.ownerId ?? null,
          channels: guild.channels.cache.size,
          roles: guild.roles.cache.size,
        },
        bot: {
          id: client.user?.id ?? null,
          tag: client.user?.tag ?? '',
          avatar: client.user?.displayAvatarURL({ size: 128 }) ?? null,
          uptimeSeconds: Math.round(process.uptime()),
          ping: client.ws?.ping ?? null,
        },
        counts: {
          panels: panels.length,
          panelsPosted: panels.filter((p) => p.posted).length,
          ticketSystems: Object.values(store.data.ticketSystems || {}).filter((s) => s.guildId === guild.id).length,
          openTickets: Object.values(store.data.tickets || {}).filter((t) => t.guildId === guild.id).length,
          giveawaysActive: Object.values(store.data.giveaways || {}).filter((g) => g.guildId === guild.id && !g.ended).length,
          giveawaysTotal: Object.values(store.data.giveaways || {}).filter((g) => g.guildId === guild.id).length,
          applications: apps.length,
          applicationsByStatus: byStatus,
          activeCooldowns: cooldowns.length,
          warns: Object.keys(store.data.warns || {}).filter((key) => key.startsWith(`${guild.id}:`)).length,
          trapTriggers: (store.data.antiraid?.triggers || []).filter((t) => t.guildId === guild.id).length,
          invitesTracked: Object.values(store.data.invites || {}).filter((r) => r && r.guildId === guild.id).length,
          scheduled: (store.data.scheduled || []).filter((s) => s.guildId === guild.id).length,
        },
        settings: publicSettings(store, guild),
        customPanels: publicCustomPanels(store, guild).length,
      });
    }

    if (action === 'options' && method === 'GET') {
      return sendJson(res, 200, optionsFor(guild));
    }

    // ---------- panels ----------
    if (action === 'panels' && method === 'GET') {
      return sendJson(res, 200, {
        panels: listPanels(client, store, guild),
        customPanels: publicCustomPanels(store, guild),
      });
    }

    if (action === 'panels' && sub === 'apply-all' && method === 'POST') {
      const results = await syncTntPanels(client, store, {
        guildId: guild.id,
        postMissing: body.postMissing !== false,
      });
      return sendJson(res, 200, { ok: true, results, panels: listPanels(client, store, guild) });
    }

    if (action === 'panels' && sub && sub2 === 'apply' && method === 'POST') {
      const results = await syncTntPanels(client, store, {
        guildId: guild.id,
        postMissing: true,
        only: [sub],
      });
      const errorLine = results.find((line) => line.startsWith('error ') || line.startsWith('no channel '));
      return sendJson(res, errorLine ? 400 : 200, {
        ok: !errorLine,
        message: errorLine || results.join(', ') || 'Applied.',
        results,
        panels: listPanels(client, store, guild),
      });
    }

    if (action === 'panels' && sub && !sub2 && method === 'PUT') {
      // Save an override for a built-in panel, then optionally apply it.
      const item = buildPanels(guild, store).find((panel) => panel.key === sub);
      if (!item || item.builtin === false) return sendJson(res, 404, { error: 'Panel not found.' });
      const current = { ...(panelOverride(guild, sub) || {}) };
      if (body.title !== undefined) {
        const value = trimmed(body.title, 240);
        if (value) current.title = value;
        else delete current.title;
      }
      if (body.description !== undefined) {
        const value = str(body.description, 4000);
        if (value.trim()) current.description = value;
        else delete current.description;
      }
      if (body.color !== undefined) {
        const value = trimmed(body.color, 7);
        if (/^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(value)) current.color = value;
        else delete current.color;
      }
      if (body.channelId !== undefined) {
        const value = trimmed(body.channelId, 30);
        if (!value || value === 'default') delete current.channelId;
        else {
          const channel = guild.channels.cache.get(value);
          if (!channel || !isTextType(channel.type)) return sendJson(res, 400, { error: 'Pick a text channel.' });
          current.channelId = channel.id;
        }
      }
      if (!store.data.panelOverrides) store.data.panelOverrides = {};
      if (!store.data.panelOverrides[guild.id]) store.data.panelOverrides[guild.id] = {};
      if (Object.keys(current).length) store.data.panelOverrides[guild.id][sub] = current;
      else delete store.data.panelOverrides[guild.id][sub];
      store.save();
      let results = [];
      if (body.apply) {
        results = await syncTntPanels(client, store, { guildId: guild.id, postMissing: true, only: [sub] });
      }
      return sendJson(res, 200, { ok: true, results, panels: listPanels(client, store, guild) });
    }

    if (action === 'panels' && sub && !sub2 && method === 'DELETE') {
      if (!store.data.panelOverrides?.[guild.id]) return sendJson(res, 200, { ok: true, panels: listPanels(client, store, guild) });
      delete store.data.panelOverrides[guild.id][sub];
      store.save();
      const results = await syncTntPanels(client, store, { guildId: guild.id, postMissing: false, only: [sub] });
      return sendJson(res, 200, { ok: true, results, panels: listPanels(client, store, guild) });
    }

    // ---------- custom panels ----------
    if (action === 'custom-panels') {
      if (!store.data.customPanels) store.data.customPanels = {};
      if (!Array.isArray(store.data.customPanels[guild.id])) store.data.customPanels[guild.id] = [];
      const list = store.data.customPanels[guild.id];

      if (method === 'POST') {
        const title = trimmed(body.title, 250);
        if (!title) return sendJson(res, 400, { error: 'A title is needed.' });
        const channel = guild.channels.cache.get(trimmed(body.channelId, 30));
        if (!channel || !isTextType(channel.type)) return sendJson(res, 400, { error: 'Pick a text channel for the panel.' });
        const panel = {
          id: store.newId('cp'),
          title,
          description: str(body.description ?? '', 4000),
          color: /^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(trimmed(body.color, 7)) ? trimmed(body.color, 7) : '#1e2129',
          channelId: channel.id,
          fields: cleanFields(body.fields),
          buttons: cleanButtons(body.buttons),
          actionButton: ['verify', 'apply'].includes(body.actionButton) ? body.actionButton : 'none',
          createdAt: Date.now(),
          updatedAt: Date.now(),
        };
        list.push(panel);
        store.save();
        const results = await syncTntPanels(client, store, {
          guildId: guild.id,
          postMissing: true,
          only: [customPanelKey(panel.id)],
        });
        const errorLine = results.find((line) => line.startsWith('error ') || line.startsWith('no channel '));
        return sendJson(res, errorLine ? 400 : 200, {
          ok: !errorLine,
          message: errorLine || 'Panel posted.',
          id: panel.id,
          results,
          panels: listPanels(client, store, guild),
          customPanels: publicCustomPanels(store, guild),
        });
      }

      if (sub && !sub2 && method === 'PUT') {
        const panel = list.find((item) => item.id === sub);
        if (!panel) return sendJson(res, 404, { error: 'Panel not found.' });
        const title = trimmed(body.title, 250);
        if (!title) return sendJson(res, 400, { error: 'A title is needed.' });
        const channel = guild.channels.cache.get(trimmed(body.channelId, 30));
        if (!channel || !isTextType(channel.type)) return sendJson(res, 400, { error: 'Pick a text channel for the panel.' });
        const key = customPanelKey(panel.id);
        const record = store.data.panels?.[`${guild.id}:${key}`];
        if (record && record.channelId && record.channelId !== channel.id) {
          // Channel changed: remove the old posted panel first.
          const oldChannel = guild.channels.cache.get(record.channelId);
          const oldMessage = await oldChannel?.messages.fetch(record.messageId).catch(() => null);
          if (oldMessage) await oldMessage.delete().catch(() => {});
          delete store.data.panels[`${guild.id}:${key}`];
        }
        panel.title = title;
        panel.description = str(body.description ?? '', 4000);
        panel.color = /^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(trimmed(body.color, 7)) ? trimmed(body.color, 7) : '#1e2129';
        panel.channelId = channel.id;
        panel.fields = cleanFields(body.fields);
        panel.buttons = cleanButtons(body.buttons);
        panel.actionButton = ['verify', 'apply'].includes(body.actionButton) ? body.actionButton : 'none';
        panel.updatedAt = Date.now();
        store.save();
        const results = await syncTntPanels(client, store, {
          guildId: guild.id,
          postMissing: true,
          only: [key],
        });
        const errorLine = results.find((line) => line.startsWith('error ') || line.startsWith('no channel '));
        return sendJson(res, errorLine ? 400 : 200, {
          ok: !errorLine,
          message: errorLine || 'Panel updated.',
          results,
          panels: listPanels(client, store, guild),
          customPanels: publicCustomPanels(store, guild),
        });
      }

      if (sub && !sub2 && method === 'DELETE') {
        const index = list.findIndex((item) => item.id === sub);
        if (index === -1) return sendJson(res, 404, { error: 'Panel not found.' });
        const key = customPanelKey(sub);
        const recordKey = `${guild.id}:${key}`;
        const record = store.data.panels?.[recordKey];
        if (record?.messageId) {
          const channel = guild.channels.cache.get(record.channelId);
          const message = await channel?.messages.fetch(record.messageId).catch(() => null);
          if (message) await message.delete().catch(() => {});
          delete store.data.panels[recordKey];
        }
        list.splice(index, 1);
        store.save();
        return sendJson(res, 200, {
          ok: true,
          panels: listPanels(client, store, guild),
          customPanels: publicCustomPanels(store, guild),
        });
      }
    }

    // ---------- tickets ----------
    if (action === 'tickets' && !sub && method === 'GET') {
      return sendJson(res, 200, ticketData(guild));
    }

    if (action === 'tickets' && !sub && method === 'POST') {
      const channel = guild.channels.cache.get(trimmed(body.channelId, 30));
      if (!channel || !isTextType(channel.type)) return sendJson(res, 400, { error: 'Pick a text channel for the ticket panel.' });
      const categoryName = trimmed(body.categoryName, 80) || 'Tickets';
      const staffRoleName = trimmed(body.staffRoleName, 80) || 'TNT・Staff';
      const types = (Array.isArray(body.types) ? body.types : [])
        .map((type) => ({
          label: trimmed(type?.label, 80),
          emoji: trimmed(type?.emoji, 32) || undefined,
        }))
        .filter((type) => type.label)
        .slice(0, 5);
      if (!types.length) return sendJson(res, 400, { error: 'Add at least one ticket type (button).' });
      let result;
      try {
        result = await createTicketSystem({
          guild,
          currentChannel: channel,
          action: { panelChannel: `<#${channel.id}>`, categoryName, staffRoleName, ticketTypes: types },
          store,
          client,
        });
      } catch (error) {
        return sendJson(res, 400, { error: error.message });
      }
      return sendJson(res, result.ok ? 200 : 400, {
        ok: result.ok,
        message: result.message,
        ...ticketData(guild),
      });
    }

    if (action === 'tickets' && sub && !sub2 && method === 'DELETE') {
      const system = store.data.ticketSystems?.[sub];
      if (!system || system.guildId !== guild.id) return sendJson(res, 404, { error: 'Ticket system not found.' });
      const channel = guild.channels.cache.get(system.panelChannelId);
      const message = await channel?.messages.fetch(system.panelMessageId).catch(() => null);
      if (message) await message.delete().catch(() => {});
      delete store.data.ticketSystems[sub];
      store.save();
      return sendJson(res, 200, { ok: true, message: 'Ticket system removed.', ...ticketData(guild) });
    }

    if (action === 'tickets' && sub && sub2 === 'close' && method === 'POST') {
      const ticket = store.data.tickets?.[sub];
      if (!ticket || ticket.guildId !== guild.id) return sendJson(res, 404, { error: 'Ticket not found.' });
      const channel = guild.channels.cache.get(sub);
      if (channel) await channel.delete('Ticket closed from web dashboard').catch(() => {});
      delete store.data.tickets[sub];
      store.save();
      return sendJson(res, 200, { ok: true, message: 'Ticket closed.', ...ticketData(guild) });
    }

    // ---------- automod ----------
    if (action === 'automod' && method === 'GET') {
      return sendJson(res, 200, publicAutoMod(store));
    }

    if (action === 'automod' && method === 'PUT') {
      const cfg = getAutoMod(store);
      if (typeof body.enabled === 'boolean') cfg.enabled = body.enabled;
      if (typeof body.deleteLinks === 'boolean') cfg.deleteLinks = body.deleteLinks;
      if (typeof body.spamEnabled === 'boolean') cfg.spamEnabled = body.spamEnabled;
      if (typeof body.raidEnabled === 'boolean') cfg.raidEnabled = body.raidEnabled;
      if (['none', 'timeout', 'kick', 'ban', 'mute'].includes(body.punishment)) cfg.punishment = body.punishment;
      if (Number.isFinite(Number(body.timeoutMinutes))) {
        cfg.timeoutMs = Math.min(Math.max(Math.round(Number(body.timeoutMinutes)), 1), 40320) * 60000;
      }
      if (Number.isFinite(Number(body.spamThreshold))) {
        cfg.spamThreshold = Math.min(Math.max(Math.round(Number(body.spamThreshold)), 2), 50);
      }
      if (Number.isFinite(Number(body.spamWindowSeconds))) {
        cfg.spamWindowMs = Math.min(Math.max(Math.round(Number(body.spamWindowSeconds)), 1), 600) * 1000;
      }
      if (Number.isFinite(Number(body.raidThreshold))) {
        cfg.raidThreshold = Math.min(Math.max(Math.round(Number(body.raidThreshold)), 2), 100);
      }
      if (Number.isFinite(Number(body.raidWindowSeconds))) {
        cfg.raidWindowMs = Math.min(Math.max(Math.round(Number(body.raidWindowSeconds)), 5), 600) * 1000;
      }
      if (Array.isArray(body.wordFilter)) {
        cfg.wordFilter = body.wordFilter.map((word) => trimmed(word, 80)).filter(Boolean).slice(0, 100);
      }
      if (Array.isArray(body.exemptChannels)) {
        cfg.exemptChannels = body.exemptChannels
          .map((id) => trimmed(id, 30))
          .filter((id) => guild.channels.cache.has(id));
      }
      if (Array.isArray(body.exemptRoles)) {
        cfg.exemptRoles = body.exemptRoles.map((id) => trimmed(id, 30)).filter((id) => guild.roles.cache.has(id));
      }
      if (body.mutedRoleId !== undefined) {
        const value = trimmed(body.mutedRoleId, 30);
        cfg.mutedRoleId = value && guild.roles.cache.has(value) ? value : null;
      }
      if (body.staffPingRoleId !== undefined) {
        const value = trimmed(body.staffPingRoleId, 30);
        cfg.staffPingRoleId = value && guild.roles.cache.has(value) ? value : null;
      }
      store.save();
      // Keep the AutoMod staff panel text in step with these settings.
      const results = await syncTntPanels(client, store, {
        guildId: guild.id,
        postMissing: false,
        only: ['staff-automod'],
      });
      return sendJson(res, 200, { ok: true, automod: publicAutoMod(store), results });
    }

    // ---------- feature settings ----------
    if (action === 'settings' && method === 'GET') {
      return sendJson(res, 200, { settings: publicSettings(store, guild) });
    }

    if (action === 'settings' && method === 'PUT') {
      if (!store.data.settings) store.data.settings = {};
      const settings = store.data.settings;
      if (typeof body.welcomeEnabled === 'boolean') settings.welcomeEnabled = body.welcomeEnabled;
      if (typeof body.memberLogs === 'boolean') settings.memberLogs = body.memberLogs;
      if (typeof body.trapEnabled === 'boolean') settings.trapEnabled = body.trapEnabled;
      const updateChannel = (field, value) => {
        const id = trimmed(value, 30);
        if (!id || id === 'none') {
          settings[field] = null;
          return null;
        }
        const channel = guild.channels.cache.get(id);
        if (!channel || !isTextType(channel.type)) return 'Pick a text channel.';
        settings[field] = channel.id;
        return null;
      };
      if (body.welcomeChannelId !== undefined) {
        const error = updateChannel('welcomeChannelId', body.welcomeChannelId);
        if (error) return sendJson(res, 400, { error });
      }
      if (body.memberLogChannelId !== undefined) {
        const error = updateChannel('memberLogChannelId', body.memberLogChannelId);
        if (error) return sendJson(res, 400, { error });
      }
      store.save();
      return sendJson(res, 200, { ok: true, settings: publicSettings(store, guild) });
    }

    // ---------- roles configuration (join roles and role connections) ----------
    if (action === 'roles' && !sub && method === 'GET') {
      return sendJson(res, 200, { config: publicRoleConfig(guild) });
    }

    if (action === 'roles' && !sub && method === 'PUT') {
      if (!store.data.roleConfig) store.data.roleConfig = {};
      const next = { ...getRoleConfig(store, guild.id) };
      if (typeof body.joinRolesEnabled === 'boolean') next.joinRolesEnabled = body.joinRolesEnabled;
      if (Array.isArray(body.joinRoleIds)) {
        const ids = body.joinRoleIds
          .map((id) => trimmed(id, 30))
          .filter((id) => guild.roles.cache.has(id) && id !== guild.id);
        next.joinRoleIds = [...new Set(ids)].slice(0, 15);
      }
      if (typeof body.connectionsEnabled === 'boolean') next.connectionsEnabled = body.connectionsEnabled;
      if (Array.isArray(body.connections)) {
        const seen = new Set();
        const list = [];
        for (const item of body.connections.slice(0, 25)) {
          const fromRoleId = trimmed(item?.fromRoleId, 30);
          const toRoleId = trimmed(item?.toRoleId, 30);
          if (!fromRoleId || !toRoleId || fromRoleId === toRoleId) continue;
          if (fromRoleId === guild.id || toRoleId === guild.id) continue;
          if (!guild.roles.cache.has(fromRoleId) || !guild.roles.cache.has(toRoleId)) continue;
          const key = `${fromRoleId}:${toRoleId}`;
          if (seen.has(key)) continue;
          seen.add(key);
          list.push({ fromRoleId, toRoleId, removeOnLoss: Boolean(item?.removeOnLoss) });
        }
        next.connections = list;
      }
      store.data.roleConfig[guild.id] = next;
      store.save();
      return sendJson(res, 200, { ok: true, config: publicRoleConfig(guild) });
    }

    // ---------- verification panel settings ----------
    if (action === 'verification' && !sub && method === 'GET') {
      return sendJson(res, 200, { verification: publicVerification(guild) });
    }

    if (action === 'verification' && !sub && method === 'PUT') {
      if (!store.data.verification) store.data.verification = {};
      const next = { ...getVerification(store, guild.id) };
      if (typeof body.enabled === 'boolean') next.enabled = body.enabled;
      if (body.roleId !== undefined) {
        const id = trimmed(body.roleId, 30);
        if (!id || id === 'none' || id === 'default') next.roleId = null;
        else {
          const role = guild.roles.cache.get(id);
          if (!role || role.id === guild.id) return sendJson(res, 400, { error: 'Pick a role for verification.' });
          next.roleId = role.id;
        }
      }
      if (body.channelId !== undefined) {
        const id = trimmed(body.channelId, 30);
        if (!id || id === 'none' || id === 'default') next.channelId = null;
        else {
          const channel = guild.channels.cache.get(id);
          if (!channel || !isTextType(channel.type)) {
            return sendJson(res, 400, { error: 'Pick a text channel for the verify panel.' });
          }
          next.channelId = channel.id;
        }
      }
      if (body.title !== undefined) next.title = trimmed(body.title, 250);
      if (body.description !== undefined) next.description = str(body.description, 2000);
      if (body.color !== undefined) {
        const color = trimmed(body.color, 7);
        next.color = /^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(color) ? color : '';
      }
      if (body.buttonLabel !== undefined) next.buttonLabel = trimmed(body.buttonLabel, 80) || 'Verify';
      if (body.buttonEmoji !== undefined) next.buttonEmoji = trimmed(body.buttonEmoji, 32);
      if (body.buttonStyle !== undefined) {
        next.buttonStyle = ['green', 'blue', 'grey', 'red'].includes(body.buttonStyle) ? body.buttonStyle : 'green';
      }
      if (Array.isArray(body.linkButtons)) {
        next.linkButtons = body.linkButtons
          .map((button) => ({
            label: trimmed(button?.label, 80),
            url: trimmed(button?.url, 500),
            emoji: trimmed(button?.emoji, 32),
          }))
          .filter((button) => button.label && /^https?:\/\//i.test(button.url))
          .slice(0, 4);
      }
      if (body.successMessage !== undefined) next.successMessage = str(body.successMessage, 1500).trim();
      store.data.verification[guild.id] = next;
      store.save();
      let results = [];
      if (body.apply) {
        results = await syncTntPanels(client, store, { guildId: guild.id, postMissing: true, only: ['verify'] });
      }
      const errorLine = results.find((line) => line.startsWith('error ') || line.startsWith('no channel '));
      return sendJson(res, errorLine ? 400 : 200, {
        ok: !errorLine,
        message: errorLine || (body.apply ? 'Verification settings saved and panel updated.' : 'Verification settings saved.'),
        results,
        verification: publicVerification(guild),
        panels: listPanels(client, store, guild),
      });
    }

    if (action === 'verification' && sub === 'apply' && method === 'POST') {
      const results = await syncTntPanels(client, store, { guildId: guild.id, postMissing: true, only: ['verify'] });
      const errorLine = results.find((line) => line.startsWith('error ') || line.startsWith('no channel '));
      return sendJson(res, errorLine ? 400 : 200, {
        ok: !errorLine,
        message: errorLine || 'Verification panel updated.',
        results,
        verification: publicVerification(guild),
        panels: listPanels(client, store, guild),
      });
    }

    // ---------- announcements ----------
    if (action === 'announcements' && method === 'GET') {
      const items = (store.data.scheduled || [])
        .filter((item) => item.guildId === guild.id)
        .sort((a, b) => a.when - b.when)
        .map((item) => ({
          id: item.id || `${item.when}:${item.channelId}`,
          channelId: item.channelId,
          channelName: guild.channels.cache.get(item.channelId)?.name ?? null,
          text: item.text ?? '',
          title: item.title ?? '',
          description: item.description ?? '',
          color: item.color ?? '',
          when: item.when,
          by: item.by ?? null,
        }));
      return sendJson(res, 200, { scheduled: items });
    }

    if (action === 'announcements' && method === 'POST') {
      const channel = guild.channels.cache.get(trimmed(body.channelId, 30));
      if (!channel || !isTextType(channel.type)) return sendJson(res, 400, { error: 'Pick a text channel.' });
      const text = trimmed(body.text, 2000);
      const title = trimmed(body.title, 250);
      const description = str(body.description ?? '', 4000);
      if (!text && !title && !description.trim()) return sendJson(res, 400, { error: 'Write a message or a title/text.' });
      const minutes = Number(body.minutes);
      const job = {
        guildId: guild.id,
        channelId: channel.id,
        text,
        title,
        description,
        color: /^#[0-9a-f]{3}([0-9a-f]{6})?$/i.test(trimmed(body.color, 7)) ? trimmed(body.color, 7) : '',
      };
      if (Number.isFinite(minutes) && minutes > 0) {
        const entry = {
          id: store.newId('an'),
          ...job,
          when: Date.now() + Math.min(Math.max(minutes, 1), 43200) * 60000,
          by: 'dashboard',
        };
        store.data.scheduled = store.data.scheduled || [];
        store.data.scheduled.push(entry);
        store.save();
        return sendJson(res, 200, { ok: true, scheduled: true, when: entry.when, message: 'Announcement scheduled.' });
      }
      try {
        await channel.send(announcementPayload(job));
      } catch (error) {
        return sendJson(res, 400, { error: `Could not send: ${error.message}` });
      }
      return sendJson(res, 200, { ok: true, sent: true, message: 'Announcement sent.' });
    }

    if (action === 'announcements' && sub && method === 'DELETE') {
      const before = (store.data.scheduled || []).length;
      store.data.scheduled = (store.data.scheduled || []).filter(
        (item) => item.guildId !== guild.id || (item.id || `${item.when}:${item.channelId}`) !== sub,
      );
      if (store.data.scheduled.length === before) return sendJson(res, 404, { error: 'Scheduled message not found.' });
      store.save();
      return sendJson(res, 200, { ok: true, message: 'Scheduled message removed.' });
    }

    // ---------- giveaways ----------
    if (action === 'giveaways' && !sub && method === 'GET') {
      return sendJson(res, 200, { giveaways: giveawayData(guild) });
    }

    if (action === 'giveaways' && !sub && method === 'POST') {
      const channel = guild.channels.cache.get(trimmed(body.channelId, 30));
      if (!channel || !isTextType(channel.type)) return sendJson(res, 400, { error: 'Pick a text channel.' });
      const prize = trimmed(body.prize, 200);
      if (!prize) return sendJson(res, 400, { error: 'Write the prize name.' });
      const winners = Math.min(Math.max(Math.round(Number(body.winners) || 1), 1), 20);
      const minutes = Math.min(Math.max(Math.round(Number(body.minutes) || 60), 1), 10080);
      const roleId = trimmed(body.requiredRoleId, 30);
      const action_ = {
        channel: `<#${channel.id}>`,
        prize,
        winners,
        durationMinutes: minutes,
        requiredRole: roleId && guild.roles.cache.has(roleId) ? `<@&${roleId}>` : null,
      };
      let result;
      try {
        result = await startGiveaway({ guild, currentChannel: channel, action: action_, store, client, hostId: 'dashboard' });
      } catch (error) {
        return sendJson(res, 400, { error: error.message });
      }
      return sendJson(res, result.ok ? 200 : 400, {
        ok: result.ok,
        message: result.message,
        giveaways: giveawayData(guild),
      });
    }

    if (action === 'giveaways' && sub && sub2 === 'end' && method === 'POST') {
      const giveaway = store.data.giveaways?.[sub];
      if (!giveaway || giveaway.guildId !== guild.id) return sendJson(res, 404, { error: 'Giveaway not found.' });
      const result = await endGiveaway(client, store, sub);
      return sendJson(res, result.ok ? 200 : 400, {
        ok: result.ok,
        message: result.message,
        giveaways: giveawayData(guild),
      });
    }

    if (action === 'giveaways' && sub && sub2 === 'reroll' && method === 'POST') {
      const giveaway = store.data.giveaways?.[sub];
      if (!giveaway || giveaway.guildId !== guild.id) return sendJson(res, 404, { error: 'Giveaway not found.' });
      const result = await rerollGiveaway(client, store, sub, Math.min(Math.max(Math.round(Number(body.count) || 1), 1), 20));
      return sendJson(res, result.ok ? 200 : 400, {
        ok: result.ok,
        message: result.message,
        giveaways: giveawayData(guild),
      });
    }

    // ---------- invite tracker ----------
    if (action === 'invites' && !sub && method === 'GET') {
      return sendJson(res, 200, await inviteData(guild));
    }

    if (action === 'invites' && !sub && method === 'POST') {
      const channel = guild.channels.cache.get(trimmed(body.channelId, 30));
      if (!channel || !isTextType(channel.type)) return sendJson(res, 400, { error: 'Pick a text channel for the invite.' });
      const maxAgeMinutes = Math.min(Math.max(Math.round(Number(body.maxAgeMinutes) || 0), 0), 10080);
      const maxUses = Math.min(Math.max(Math.round(Number(body.maxUses) || 0), 0), 100);
      let invite;
      try {
        invite = await channel.createInvite({
          maxAge: maxAgeMinutes * 60,
          maxUses,
          unique: true,
          reason: 'Created from TNT web dashboard',
        });
      } catch (error) {
        return sendJson(res, 400, { error: `Could not create the invite: ${error.message}` });
      }
      const url = `https://discord.gg/${invite.code}`;
      return sendJson(res, 200, {
        ok: true,
        message: `Invite created: ${url}`,
        invite: { code: invite.code, url, channelId: channel.id, channelName: channel.name },
        ...(await inviteData(guild)),
      });
    }

    if (action === 'invites' && sub && !sub2 && method === 'DELETE') {
      const code = trimmed(sub, 64);
      if (!code) return sendJson(res, 400, { error: 'An invite code is needed.' });
      try {
        await guild.invites.delete(code, 'Revoked from TNT web dashboard');
      } catch (error) {
        return sendJson(res, 400, { error: `Could not delete the invite: ${error.message}` });
      }
      return sendJson(res, 200, {
        ok: true,
        message: `Invite ${code} removed.`,
        ...(await inviteData(guild)),
      });
    }

    // ---------- recruitment, cooldowns, warns, trap ----------
    if (action === 'recruitment' && method === 'GET') {
      const apps = Object.entries(store.data.recruitment?.applications || {})
        .filter(([, app]) => app && app.guildId === guild.id)
        .map(([id, app]) => ({
          id,
          userId: app.userId,
          ign: app.ign ?? '',
          status: app.status ?? 'pending',
          createdAt: app.createdAt ?? null,
          cooldownUntil: app.cooldownUntil ?? null,
        }))
        .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
      const now = Date.now();
      const cooldowns = Object.entries(store.data.recruitment?.cooldowns || {})
        .filter(([, record]) => record && record.guildId === guild.id)
        .map(([key, record]) => ({
          key,
          userId: record.userId,
          expiresAt: record.expiresAt,
          active: record.expiresAt > now,
        }))
        .sort((a, b) => b.expiresAt - a.expiresAt);
      const warns = Object.entries(store.data.warns || {})
        .filter(([key]) => key.startsWith(`${guild.id}:`))
        .map(([key, record]) => ({ userId: key.slice(guild.id.length + 1), count: record.count, lastAt: record.lastAt }));
      const triggers = (store.data.antiraid?.triggers || []).filter((t) => t.guildId === guild.id).slice(0, 50);
      return sendJson(res, 200, { applications: apps, cooldowns, warns, triggers });
    }

    if (action === 'cooldowns' && sub === 'remove' && method === 'POST') {
      const userId = trimmed(body.userId, 30);
      if (!/^\d{15,25}$/.test(userId)) return sendJson(res, 400, { error: 'A numeric user id is needed.' });
      const data = store.data.recruitment || { applications: {}, cooldowns: {} };
      const key = `${guild.id}:${userId}`;
      let changed = Boolean(data.cooldowns?.[key]);
      delete data.cooldowns?.[key];
      for (const app of Object.values(data.applications || {})) {
        if (app && app.guildId === guild.id && app.userId === userId && app.cooldownUntil) {
          app.cooldownUntil = null;
          changed = true;
        }
      }
      // Swap the Discord roles when possible.
      try {
        const member = await guild.members.fetch(userId).catch(() => null);
        if (member) {
          const cooldownRole = guild.roles.cache.find((role) => role.name === 'TNT・Cooldown');
          const applicantRole = guild.roles.cache.find((role) => role.name === 'TNT・Applicant');
          if (cooldownRole && member.roles.cache.has(cooldownRole.id)) {
            await member.roles.remove(cooldownRole, 'Cooldown removed from web dashboard');
            changed = true;
          }
          if (applicantRole && !member.roles.cache.has(applicantRole.id)) {
            await member.roles.add(applicantRole, 'Cooldown removed from web dashboard');
            changed = true;
          }
        }
      } catch {
        // The role change is optional.
      }
      store.save();
      return sendJson(res, 200, {
        ok: true,
        message: changed ? `Cooldown removed for user ${userId}.` : 'This user has no cooldown record.',
      });
    }

    if (action === 'warns' && sub && method === 'DELETE') {
      const key = `${guild.id}:${sub}`;
      if (!store.data.warns?.[key]) return sendJson(res, 404, { error: 'No warnings saved for this user.' });
      delete store.data.warns[key];
      store.save();
      return sendJson(res, 200, { ok: true, message: 'Warnings cleared.' });
    }

    if (action === 'trap' && sub === 'clear' && method === 'POST') {
      store.data.antiraid = store.data.antiraid || {};
      store.data.antiraid.triggers = (store.data.antiraid.triggers || []).filter((t) => t.guildId !== guild.id);
      store.save();
      return sendJson(res, 200, { ok: true, message: 'Trap history cleared.' });
    }

    if (action === 'trap' && sub === 'ensure' && method === 'POST') {
      const trap = await ensureTrapChannel(guild);
      if (!trap.channel) return sendJson(res, 400, { ok: false, message: 'Could not create the trap channel. Check the bot permissions.' });
      const results = await syncTntPanels(client, store, { guildId: guild.id, postMissing: true, only: ['trap'] });
      return sendJson(res, 200, {
        ok: true,
        message: trap.created ? 'Trap channel created.' : 'Trap channel already exists.',
        results,
        panels: listPanels(client, store, guild),
      });
    }

    return sendJson(res, 404, { error: 'Not found.' });
  }

  return http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://localhost');
    handle(req, res, url).catch((error) => {
      console.error('Dashboard request failed:', error?.message || error);
      if (res.headersSent) {
        res.end();
        return;
      }
      sendJson(res, error?.status || 500, { error: error?.message || 'Server error.' });
    });
  });
}

/** Starts the dashboard inside the bot process. */
export function startDashboard(client, store) {
  if (!config.webEnabled) {
    console.log('Web dashboard: off (WEB_ENABLED=false).');
    return null;
  }
  const server = createDashboardServer({ client, store });
  server.on('error', (error) => {
    console.warn(`Web dashboard failed on port ${config.webPort}: ${error.message}`);
  });
  server.listen(config.webPort, '0.0.0.0', () => {
    console.log(`Web dashboard listening on port ${config.webPort}.`);
    if (!config.dashboardPassword) {
      console.warn('Web dashboard is locked: DASHBOARD_PASSWORD is not set. Add it to the host environment variables and restart.');
    }
  });
  return server;
}

/** Clean helpers for dashboard form data. */
function cleanFields(input) {
  if (!Array.isArray(input)) return [];
  return input
    .map((field) => ({
      name: trimmed(field?.name, 256),
      value: str(field?.value ?? '', 1024),
      inline: Boolean(field?.inline),
    }))
    .filter((field) => field.name || field.value.trim())
    .slice(0, 25);
}

function cleanButtons(input) {
  if (!Array.isArray(input)) return [];
  return input
    .map((button) => ({
      label: trimmed(button?.label, 80),
      url: trimmed(button?.url, 500),
      emoji: trimmed(button?.emoji, 32),
    }))
    .filter((button) => button.label && /^https?:\/\//i.test(button.url))
    .slice(0, 5);
}

