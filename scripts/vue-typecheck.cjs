#!/usr/bin/env node
const { run } = require('vue-tsc')

run(require.resolve('@typescript/typescript6/lib/tsc.js'))
