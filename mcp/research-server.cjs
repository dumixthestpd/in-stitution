#!/usr/bin/env node
const { createServer, serve } = require('./server.cjs');
const { createResearchCoordinator } = require('./research.cjs');
const research = createResearchCoordinator();
serve(createServer(undefined, undefined, research), () => research.close());
