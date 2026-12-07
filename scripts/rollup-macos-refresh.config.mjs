// Copyright 2026 hhhoratioxu. SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import alias from "@rollup/plugin-alias";
import { nodeResolve } from "@rollup/plugin-node-resolve";

const responseSource = readFileSync(new URL("../Loon/script/response.bundle.js", import.meta.url), "utf8");
const builds = [
	{ name: "mapkit-macos-refresh", module: "./macos-native-refresh.mjs", entrypoint: "main", args: "process.argv.slice(2)" },
	{ name: "mapkit-surge-helper", module: "./macos-surge-helper.mjs", entrypoint: "serveSurgeRefresh", args: "Number(process.argv[2])" },
];

export default builds.map(build => {
	const entry = "\0" + build.name;
	const modulePath = fileURLToPath(new URL(build.module, import.meta.url));
	return {
		input: entry,
		external: id => id.startsWith("node:"),
		output: {
			file: `dist/${build.name}.mjs`,
			format: "es",
			banner: "/* MapKit macOS native refresh. Apache-2.0. See LICENSE and NOTICE. */",
		},
		plugins: [
			{
				name: "macos-refresh-entry",
				resolveId: id => id === entry ? entry : null,
				load: id => id === entry ? `
					import { ${build.entrypoint} } from ${JSON.stringify(modulePath)};
					try {
						await ${build.entrypoint}(${build.args}, ${JSON.stringify(responseSource)});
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
});
