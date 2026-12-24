export const VIEW_CHANNEL = 1 << 0;
export const SEND_MESSAGES = 1 << 1;
export const CONNECT = 1 << 2;
export const MANAGE_MESSAGES = 1 << 3;
export const ADD_REACTIONS = 1 << 10;
export const ATTACH_FILES = 1 << 11;
export const ADMINISTRATOR = 1 << 9;
export const ALL = (1 << 27) - 1;
export const CHANNEL =
  (1 << 0) | (1 << 1) | (1 << 2) | (1 << 3) | (1 << 4) | (1 << 5) | (1 << 7) |
  (1 << 10) | (1 << 11) | (1 << 12) | (1 << 13) | (1 << 14) | (1 << 15) | (1 << 16) |
  (1 << 17) | (1 << 18) | (1 << 19) | (1 << 25) | (1 << 26);

export const NAMES = [
  ['view_channel', 1 << 0],
  ['send_messages', 1 << 1],
  ['connect', 1 << 2],
  ['manage_messages', 1 << 3],
  ['manage_channels', 1 << 4],
  ['manage_roles', 1 << 5],
  ['kick_members', 1 << 6],
  ['create_invite', 1 << 7],
  ['manage_server', 1 << 8],
  ['administrator', 1 << 9],
  ['add_reactions', 1 << 10],
  ['attach_files', 1 << 11],
  ['embed_links', 1 << 12],
  ['mention_everyone', 1 << 13],
  ['read_history', 1 << 14],
  ['speak', 1 << 15],
  ['video', 1 << 16],
  ['mute_members', 1 << 17],
  ['deafen_members', 1 << 18],
  ['move_members', 1 << 19],
  ['ban_members', 1 << 20],
  ['moderate_members', 1 << 21],
  ['change_nickname', 1 << 22],
  ['manage_nicknames', 1 << 23],
  ['view_audit_log', 1 << 24],
  ['follow_announcements', 1 << 25],
  ['publish_announcements', 1 << 26],
];

export function missing(bits, required) {
  return required & ~bits;
}

export function permissionNames(bits) {
  return NAMES.filter(([, b]) => bits & b).map(([n]) => n);
}

function basePermissions(server, userId, memberRoles) {
  if (Number(userId) === Number(server.ownerId ?? server.owner_id)) return ALL;
  let p = Number(server.everyone);
  for (const role of server.roles ?? []) {
    if (memberRoles.map(Number).includes(Number(role.id))) p |= Number(role.permissions);
  }
  if (p & ADMINISTRATOR) return ALL;
  return p;
}

export function channelPermissions(server, userId, memberRoles, overrides) {
  const base = basePermissions(server, userId, memberRoles ?? []);
  if (base & ADMINISTRATOR) return ALL;
  let p = base;
  const apply = (bits, allow, deny) => (bits & ~(Number(deny) & CHANNEL)) | (Number(allow) & CHANNEL);
  const list = overrides ?? [];
  const everyone = list.find((o) => o.kind === 'everyone');
  if (everyone) p = apply(p, everyone.allow, everyone.deny);
  let allow = 0;
  let deny = 0;
  const roles = (memberRoles ?? []).map(Number);
  for (const o of list.filter((x) => x.kind === 'role' && roles.includes(Number(x.id)))) {
    allow |= Number(o.allow);
    deny |= Number(o.deny);
  }
  p = apply(p, allow, deny);
  const member = list.find((o) => o.kind === 'member' && Number(o.id) === Number(userId));
  if (member) p = apply(p, member.allow, member.deny);
  if ((p & VIEW_CHANNEL) === 0) return 0;
  return p;
}
