// Copyright 2026 hhhoratioxu. SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import alias from "@rollup/plugin-alias";
import { nodeResolve } from "@rollup/plugin-node-resolve";

const entry = "\0mapkit-macos-refresh";
const modulePath = fileURLToPath(new URL("./macos-native-refresh.mjs", import.meta.url));
const responseSource = readFileSync(new URL("../Loon/script/response.bundle.js", import.meta.url), "utf8");

export default {
	input: entry,
	external: id => id.startsWith("node:"),
	output: {
		file: "dist/mapkit-macos-refresh.mjs",
		format: "es",
		banner: "/* MapKit macOS native refresh. Apache-2.0. See LICENSE and NOTICE. */",
	},
	plugins: [
		{
			name: "macos-refresh-entry",
			resolveId: id => id === entry ? entry : null,
			load: id => id === entry ? `
				import { main } from ${JSON.stringify(modulePath)};
				try {
					await main(process.argv.slice(2), ${JSON.stringify(responseSource)});
				} catch (error) {
					console.error(error.message);
					process.exitCode = 1;
				}
			` : null,
		},
		alias({ entries: [{ find: "@nsringo/mapkit", replacement: fileURLToPath(new URL("../node_modules/@nsringo/mapkit/dist/index.js", import.meta.url)) }] }),
		nodeResolve(),
	],
};
