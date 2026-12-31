import manifest from '../app-sdk-manifest.json';

type RoleKind = { kind: string; verbs?: string[]; permissionSet?: string };
type Role = { kinds: RoleKind[] };

const roles = manifest.spec.roles as Record<string, Role>;
const bindings = manifest.spec.roleBindings as Record<string, string[]>;

const grants = (roleName: string, kind: string, verb: string): boolean =>
  (roles[roleName]?.kinds ?? []).some(
    (k) =>
      k.kind === kind &&
      ((k.verbs ?? []).includes(verb) ||
        k.permissionSet === 'editor' ||
        k.permissionSet === 'admin' ||
        (k.permissionSet === 'viewer' && verb === 'get'))
  );

const bindingGrants = (binding: string, kind: string, verb: string): boolean =>
  (bindings[binding] ?? []).some((roleName) => grants(roleName, kind, verb));

const inherited: Record<string, string[]> = {
  viewer: ['viewer'],
  editor: ['viewer', 'editor'],
  admin: ['viewer', 'editor', 'admin'],
};

const basicRoleGrants = (role: string, kind: string, verb: string): boolean =>
  (inherited[role] ?? []).some((binding) => bindingGrants(binding, kind, verb));

describe('app manifest RBAC', () => {
  it('binds achievement award delete to admin', () => {
    expect(bindingGrants('admin', 'AchievementAward', 'delete')).toBe(true);
  });

  it.each(['viewer', 'editor'])('does not let %s delete or update achievement awards', (binding) => {
    expect(bindingGrants(binding, 'AchievementAward', 'delete')).toBe(false);
    expect(bindingGrants(binding, 'AchievementAward', 'update')).toBe(false);
  });

  it('keeps viewer create and read access to achievement awards', () => {
    expect(bindingGrants('viewer', 'AchievementAward', 'create')).toBe(true);
    expect(bindingGrants('viewer', 'AchievementAward', 'get')).toBe(true);
  });

  // Grafana authorizes list with the same :get action, so get is what lets an admin find an award to withdraw.
  it('lets the admin basic role find and withdraw achievement awards', () => {
    expect(basicRoleGrants('admin', 'AchievementAward', 'get')).toBe(true);
    expect(basicRoleGrants('admin', 'AchievementAward', 'delete')).toBe(true);
  });
});
