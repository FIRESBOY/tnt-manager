import fs from 'node:fs';
import path from 'node:path';

const EMPTY = () => ({
  ticketSystems: {},
  tickets: {},
  giveaways: {},
  recruitment: { applications: {}, cooldowns: {} },
  // Community server (TNT ‖ T_T) join-TNT tickets: { tickets: {}, members: {} }.
  communityRecruitment: { tickets: {}, members: {} },
  automod: {},
  warns: {},
  attendance: {},
  scheduled: [],
  antiraid: {},
  achievements: [],
  invites: {},
  // Dashboard data:
  // panels: saved panel message ids + content hash, so a restart does not post again.
  panels: {},
  // panelOverrides: custom title, description, color or channel for a built-in panel.
  panelOverrides: {},
  // customPanels: panels made in the web dashboard.
  customPanels: {},
  // settings: feature toggles per guild.
  settings: {},
  // roleConfig: join roles and role connections per guild.
  roleConfig: {},
  // verification: verify panel settings per guild.
  verification: {},
});

export class Store {
  constructor(file) {
    this.file = file;
    this.data = EMPTY();
    this.load();
  }

  load() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.data = {
        ticketSystems: parsed.ticketSystems || {},
        tickets: parsed.tickets || {},
        giveaways: parsed.giveaways || {},
        recruitment: {
          applications: parsed.recruitment?.applications || {},
          cooldowns: parsed.recruitment?.cooldowns || {},
        },
        communityRecruitment: {
          tickets: parsed.communityRecruitment?.tickets || {},
          members: parsed.communityRecruitment?.members || {},
        },
        automod: parsed.automod || {},
        warns: parsed.warns || {},
        attendance: parsed.attendance || {},
        scheduled: parsed.scheduled || [],
        antiraid: parsed.antiraid || {},
        achievements: parsed.achievements || [],
        invites: parsed.invites || {},
        panels: parsed.panels || {},
        panelOverrides: parsed.panelOverrides || {},
        customPanels: parsed.customPanels || {},
        settings: parsed.settings || {},
        roleConfig: parsed.roleConfig || {},
        verification: parsed.verification || {},
      };
    } catch (error) {
      if (error.code !== 'ENOENT') {
        console.error(`Could not read ${this.file}. Starting with empty state: ${error.message}`);
      }
    }
  }

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
  }

  newId(prefix) {
    const taken = new Set([
      ...Object.keys(this.data.ticketSystems),
      ...Object.keys(this.data.tickets),
      ...Object.keys(this.data.giveaways),
      ...Object.keys(this.data.recruitment?.applications || {}),
    ]);
    let id;
    do {
      id = `${prefix}_${Math.random().toString(36).slice(2, 8)}`;
    } while (taken.has(id));
    return id;
  }
}
