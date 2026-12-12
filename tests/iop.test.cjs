const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../extension/core.js');
const routes = require('../extension/routes.js');
const institution = require('./fixtures/institution.cjs');
const plan = (source, profile = institution) => routes.plan(source, core.createFlow(source, Date.now(), 'fixture', profile));

test('IOP WAYFless entry selects the configured institution and retains the research target', () => {
  const alternate = core.normalizeProfile({ id: 'other', name: 'Other University', entityId: 'https://login.other.edu/idp/shibboleth', identityOrigins: ['https://login.other.edu'] });
  for (const profile of [institution, alternate]) {
    for (const source of ['https://iopscience.iop.org/', 'https://iopscience.iop.org/article/10.1088/fixture?view=full&download=0', 'https://iopscience.iop.org/book/fixture', 'https://iopscience.iop.org/journal/fixture']) {
      const route = plan(source, profile);
      assert.equal(route.id, 'iop:wayfless');
      const url = new URL(route.url);
      assert.equal(url.origin + url.pathname, 'https://myiopscience.iop.org/signin');
      assert.deepEqual([...url.searchParams], [['origin', 'deeplink'], ['entity', profile.entityId], ['target', source]]);
      assert.equal(core.isAllowedHop(url.href, core.createFlow(source, Date.now(), 'fixture', profile)), true);
    }
  }
});

test('IOP brokers remain authentication pages and unrelated IOP services stay outside the provider', () => {
  for (const source of ['https://myiopscience.iop.org/signin?origin=deeplink', 'https://ticket.iop.org/inst_login', 'https://ticket.iop.org/shibboleth']) {
    assert.equal(core.providerFor(source).id, 'iop');
    assert.equal(core.isResearchPage(source), false);
    assert.equal(plan(source), null);
  }
  assert.equal(core.isResearchPage('https://iopscience.iop.org/article/fixture'), true);
  for (const source of ['https://iopscience.iop.org.evil.test/', 'https://myiopscience.iop.org.evil.test/', 'https://publishingsupport.iopscience.iop.org/', 'https://iop.org/', 'https://publishing.iop.org/']) {
    assert.equal(core.providerFor(source), null, source);
  }
});

test('IOP shortcuts leave existing transactions, account pages and unconfigured institutions alone', () => {
  for (const key of ['SAMLRequest', 'SAMLResponse', 'RelayState', 'state', 'code', 'ticket', 'entityID', 'ENTITY', 'target', 'origin', 'return']) {
    assert.equal(plan('https://iopscience.iop.org/article/fixture?' + key + '=existing'), null, key);
  }
  for (const source of ['https://iopscience.iop.org/account', 'https://iopscience.iop.org/signin', 'https://iopscience.iop.org/article/fixture#section', 'https://iopscience.iop.org/not-an-article']) assert.equal(plan(source), null, source);
  assert.equal(plan('https://iopscience.iop.org/', core.normalizeProfile({ id: 'manual', name: 'Manual University' })), null);
});
