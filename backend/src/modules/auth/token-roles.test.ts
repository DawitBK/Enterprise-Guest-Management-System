import { composeTokenRoles, inferSsoRoleSource } from './token-roles';

describe('composeTokenRoles: the one rule for a person\'s GMS token roles', () => {
  describe('SSO could not be asked, or has nothing to say', () => {
    it('sso null -> the local roles', () => {
      expect(composeTokenRoles(['host'], null)).toEqual(['host']);
    });
    it('sso with no roles -> the local roles', () => {
      expect(composeTokenRoles(['host'], { roles: [], source: 'mapping' })).toEqual(['host']);
    });
    it('no local roles and nothing from SSO -> guest', () => {
      expect(composeTokenRoles([], null)).toEqual(['guest']);
      expect(composeTokenRoles([], { roles: [], source: 'grant' })).toEqual(['guest']);
    });
  });

  describe('source grant (explicit per-user assignment in SSO)', () => {
    it('replaces the local roles exactly: grant [host] over local [admin, host]', () => {
      expect(composeTokenRoles(['admin', 'host'], { roles: ['host'], source: 'grant' })).toEqual(['host']);
    });
    it('can grant a role the person does not hold locally', () => {
      expect(composeTokenRoles(['host'], { roles: ['reception'], source: 'grant' })).toEqual(['reception']);
    });
  });

  describe('source mapping (a role SSO maps from the person\'s groups)', () => {
    it('adds SSO\'s role to the local one: local [host] + mapping [super_admin] -> [host, super_admin]', () => {
      expect(composeTokenRoles(['host'], { roles: ['super_admin'], source: 'mapping' })).toEqual(['host', 'super_admin']);
    });
    it('keeps local roles SSO does not mention: local [admin, guest, host] + mapping [host] -> [admin, guest, host]', () => {
      expect(composeTokenRoles(['admin', 'guest', 'host'], { roles: ['host'], source: 'mapping' })).toEqual(['admin', 'guest', 'host']);
    });
    it('a person with no local roles gets exactly the mapped ones', () => {
      expect(composeTokenRoles([], { roles: ['reception'], source: 'mapping' })).toEqual(['reception']);
    });
  });

  describe('source default (SSO\'s lone guest fallback: no group matched)', () => {
    it('never demotes: local [host] + default [guest] -> [host]', () => {
      expect(composeTokenRoles(['host'], { roles: ['guest'], source: 'default' })).toEqual(['host']);
    });
    it('local [] + default [guest] -> [guest]', () => {
      expect(composeTokenRoles([], { roles: ['guest'], source: 'default' })).toEqual(['guest']);
    });
    it('never demotes a multi-role person either', () => {
      expect(composeTokenRoles(['admin', 'host'], { roles: ['guest'], source: 'default' })).toEqual(['admin', 'host']);
    });
  });

  describe('shape of the answer', () => {
    it('is deduplicated, trimmed and sorted, so the same inputs always give the same token', () => {
      expect(composeTokenRoles(['host', ' host ', 'admin'], { roles: ['super_admin', 'admin', ''], source: 'mapping' })).toEqual([
        'admin',
        'host',
        'super_admin',
      ]);
      expect(composeTokenRoles(['host', 'admin'], null)).toEqual(composeTokenRoles(['admin', 'host'], null));
    });
    it('does not mutate its inputs', () => {
      const local = ['host'];
      const sso = { roles: ['super_admin'], source: 'mapping' as const };
      composeTokenRoles(local, sso);
      expect(local).toEqual(['host']);
      expect(sso.roles).toEqual(['super_admin']);
    });
  });

  describe('the bridge and the refresh can no longer disagree (the sign-in loop)', () => {
    // The real case: SSO maps the person to super_admin, GMS holds her as host, and SSO has no explicit grant.
    // The bridge got [super_admin] and the refresh got [host] before; both now ask the same function with the same inputs.
    const local = ['host'];
    const fromSso = { roles: ['super_admin'], source: 'mapping' as const };
    it('bridge and refresh produce the same roles', () => {
      const atBridge = composeTokenRoles(local, fromSso);
      const atRefresh = composeTokenRoles(local, fromSso);
      expect(atBridge).toEqual(atRefresh);
      expect(atRefresh).toEqual(['host', 'super_admin']);
    });
    it('the token carries a role the admin dashboard accepts', () => {
      expect(composeTokenRoles(local, fromSso)).toContain('super_admin');
    });
  });
});

describe('inferSsoRoleSource: an SSO that predates initialRolesSource', () => {
  it('a lone guest is the fallback', () => {
    expect(inferSsoRoleSource(['guest'])).toBe('default');
  });
  it('anything else is read as a mapping (it can only add to what GMS holds)', () => {
    expect(inferSsoRoleSource(['super_admin'])).toBe('mapping');
    expect(inferSsoRoleSource(['guest', 'host'])).toBe('mapping');
    expect(inferSsoRoleSource(['host'])).toBe('mapping');
  });
  it('no roles at all is not a lone guest', () => {
    expect(inferSsoRoleSource([])).toBe('mapping');
  });
});
