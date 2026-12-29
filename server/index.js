'use strict';
/**
 * octopus-kit/server — the shared backend pieces of the octopus suite.
 * CommonJS, Node >= 20, zero runtime dependencies (global fetch; Express and
 * Fastify are adapted by being PASSED IN, never required here).
 *
 * `testing` is exposed lazily: it needs node:test, which a running service must
 * never load.
 */

const buildStamp = require('./build-stamp');
const appGate = require('./app-gate');
const health = require('./health');
const internal = require('./internal');
const suite = require('./suite');
const llm = require('./llm');
const layout = require('./layout');
const prefs = require('./prefs');
const kitAssets = require('./kit-assets');
const sqlite = require('./sqlite');
const staticAssets = require('./static');
const safeguards = require('./safeguards');
const userData = require('./user-data');
const routerLink = require('./router-link');
const brand = require('../brand');

const api = {
  createBuildStamp: buildStamp.createBuildStamp,
  createAppGate: appGate.createAppGate,
  slugFromEnv: appGate.slugFromEnv,
  healthRoutes: health.healthRoutes,
  requireInternalSecret: internal.requireInternalSecret,
  serviceUser: internal.serviceUser,
  userData: userData.userData,
  ownedRows: userData.ownedRows,
  dumpDatabase: userData.dumpDatabase,
  createSuite: suite.createSuite,
  createLlm: llm.createLlm,
  createRouterLink: routerLink.createRouterLink,
  layout,
  prefs,
  kitAssets: kitAssets.kitAssets,
  brand,
  secureHeaders: safeguards.secureHeaders,
  idleTimeout: safeguards.idleTimeout,
  tokenIssuedAt: safeguards.tokenIssuedAt,
  safeError: safeguards.safeError,
  auditLine: safeguards.auditLine,
  sqlitePragmas: sqlite.sqlitePragmas,
  syncSafely: sqlite.syncSafely,
  createUserDbCache: sqlite.createUserDbCache,
  staticOptions: staticAssets.staticOptions,
  warnIfNotProduction: staticAssets.warnIfNotProduction,
  modules: {
    resolve: layout.resolveModules, normalise: layout.normaliseModulePrefs,
    isEnabled: layout.isModuleEnabled, gate: layout.moduleGate,
  },
};

Object.defineProperty(api, 'testing', { enumerable: true, get: () => require('./testing') });

module.exports = api;
