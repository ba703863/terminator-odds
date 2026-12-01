#!/usr/bin/env node
import { main } from '../src/cli.js';

const code = await main();
// mcp keeps running on its own; everything else exits with its status.
if (code !== undefined) process.exitCode = code;
