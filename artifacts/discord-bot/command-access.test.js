const test = require('node:test');
const assert = require('node:assert/strict');
const { hasModsRole } = require('./command-access');

function member(roleNames, permissions = []) {
  return {
    roles: { cache: roleNames.map(name => ({ name })) },
    permissions: { has: permission => permissions.includes(permission) },
  };
}

test('Mods role grants access regardless of role-name capitalization', () => {
  assert.equal(hasModsRole(member(['Mods'])), true);
  assert.equal(hasModsRole(member(['mOdS'])), true);
});

test('Administrator permission or a similarly named role does not grant Mods-only access', () => {
  assert.equal(hasModsRole(member(['Admin'], ['Administrator'])), false);
  assert.equal(hasModsRole(member(['Mod'])), false);
  assert.equal(hasModsRole(member([])), false);
});
