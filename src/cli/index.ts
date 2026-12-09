#!/usr/bin/env node
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { main } from "./main";

// dist/cli/zerocart.mjs → the zerocart package root
const packageDir = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
process.exitCode = await main(process.argv.slice(2), process.env, packageDir);
