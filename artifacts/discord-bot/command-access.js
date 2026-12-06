function hasNamedRole(member, roleName) {
  const expectedName = String(roleName).trim().toLowerCase();
  return Boolean(expectedName && member?.roles?.cache?.some(role =>
    String(role?.name || '').trim().toLowerCase() === expectedName));
}

function hasModsRole(member) {
  return hasNamedRole(member, 'Mods');
}

module.exports = { hasNamedRole, hasModsRole };
