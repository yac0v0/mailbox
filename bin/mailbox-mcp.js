#!/usr/bin/env node
import { loadKernel } from "../src/config.js";
import { runMcpStdio } from "../src/mcp.js";
runMcpStdio(loadKernel());
