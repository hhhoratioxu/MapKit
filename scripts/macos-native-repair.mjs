import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { atomicReplace, closeMaps, digest, geodProgram, nativeCachePaths, prepareNativeDefaults, prepareNativeManifest, readEnvelope, replacePayload, resolveArguments, restoreNativeDefaults, run, stopGeoServices } from "./macos-native-cache.mjs";

export { atomicReplace, compose, readEnvelope, replacePayload, resolveArguments, validateResources } from "./macos-native-cache.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));

function savePlan(directory, plan) {
	const temporary = path.join(directory, `.plan-${process.pid}.tmp`);
	try {
		fs.writeFileSync(temporary, JSON.stringify(plan, null, 2) + "\n", { mode: 0o600, flag: "wx" });
		fs.renameSync(temporary, path.join(directory, "plan.json"));
	} finally {
		if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
	}
}

async function prepare(argumentsFile) {
	const args = resolveArguments(JSON.parse(fs.readFileSync(argumentsFile, "utf8")));
	const { manifest: manifestFile, defaults: defaultsFile } = nativeCachePaths();
	const originalManifest = fs.readFileSync(manifestFile);
	const originalDefaults = fs.readFileSync(defaultsFile);
	const { candidateDefaults, originalFlag } = prepareNativeDefaults(originalDefaults);
	const candidateManifest = await prepareNativeManifest(originalManifest, args);
	const cacheRoot = path.join(root, ".cache");
	fs.mkdirSync(cacheRoot, { recursive: true });
	const directory = fs.mkdtempSync(path.join(cacheRoot, "macos-native-repair-"));
	fs.chmodSync(directory, 0o700);
	const files = [
		{ file: manifestFile, name: "manifest", original: originalManifest, candidate: candidateManifest },
		{ file: defaultsFile, name: "defaults", original: originalDefaults, candidate: candidateDefaults },
	];
	for (const item of files) {
		for (const kind of ["original", "candidate"]) fs.writeFileSync(path.join(directory, `${item.name}.${kind}`), item[kind], { mode: 0o600, flag: "wx" });
	}
	const plan = {
		state: "prepared", args, preparedAt: new Date().toISOString(),
		files: files.map(item => ({ file: item.file, name: item.name, originalSHA256: digest(item.original), candidateSHA256: digest(item.candidate) })),
		originalFlag,
	};
	savePlan(directory, plan);
	console.log(`Prepared ${directory}`);
	console.log("Native caches are ready for an explicit apply operation.");
}

function geodPID() {
	const output = run("/bin/launchctl", ["print", `user/${process.getuid()}/com.apple.geod`]).toString();
	if (!output.includes(`program = ${geodProgram}`)) throw new Error("Unexpected current-user GeoServices executable");
	const match = output.match(/^\s*pid = (\d+)$/m);
	return match ? Number(match[1]) : null;
}

async function reloadGeoServices() {
	const before = stopGeoServices();
	run("/usr/bin/open", ["-a", "/System/Applications/Maps.app"]);
	for (let i = 0; i < 80; i++) {
		const after = geodPID();
		if (after && after !== before) return;
		await new Promise(resolve => setTimeout(resolve, 100));
	}
	throw new Error("GeoServices did not relaunch");
}

function loadPlan(directory) {
	const plan = JSON.parse(fs.readFileSync(path.join(directory, "plan.json"), "utf8"));
	const allowed = nativeCachePaths();
	if (plan.files.length !== 2 || new Set(plan.files.map(item => item.name)).size !== 2) throw new Error("Invalid native repair plan");
	for (const item of plan.files) {
		if (item.file !== allowed[item.name]) throw new Error("Unexpected native cache path");
		for (const kind of ["original", "candidate"]) {
			if (digest(fs.readFileSync(path.join(directory, `${item.name}.${kind}`))) !== item[`${kind}SHA256`]) throw new Error("Repair backup or candidate changed");
		}
	}
	return plan;
}

export function restoreCacheFiles(directory, plan) {
	for (const item of [...plan.files].reverse()) {
		const original = fs.readFileSync(path.join(directory, `${item.name}.original`));
		const candidate = fs.readFileSync(path.join(directory, `${item.name}.candidate`));
		const current = fs.readFileSync(item.file);
		if (current.equals(original)) continue;
		let replacement;
		if (current.equals(candidate)) replacement = original;
		else if (item.name === "manifest") {
			const currentBody = readEnvelope(current).find(field => field.number === 1).value;
			const ownedBody = readEnvelope(candidate).find(field => field.number === 1).value;
			if (!Buffer.from(currentBody).equals(Buffer.from(ownedBody))) continue;
			replacement = replacePayload(current, readEnvelope(original).find(field => field.number === 1).value);
		} else replacement = restoreNativeDefaults(current, plan.originalFlag);
		if (!current.equals(replacement)) atomicReplace(item.file, current, replacement);
	}
}

async function restore(directory, plan) {
	await closeMaps();
	restoreCacheFiles(directory, plan);
	plan.state = "restored";
	savePlan(directory, plan);
	await reloadGeoServices();
	console.log("Restored owned cache changes and reloaded current-user GeoServices.");
}

async function apply(directory, plan) {
	if (plan.state !== "prepared") throw new Error("Prepare a fresh plan before applying");
	for (const item of plan.files) {
		if (digest(fs.readFileSync(item.file)) !== item.originalSHA256) throw new Error("Native cache changed since preparation; prepare a fresh plan");
	}
	geodPID();
	await closeMaps();
	try {
		plan.state = "applying";
		savePlan(directory, plan);
		for (const item of plan.files) atomicReplace(item.file, fs.readFileSync(path.join(directory, `${item.name}.original`)), fs.readFileSync(path.join(directory, `${item.name}.candidate`)));
		plan.state = "applied";
		savePlan(directory, plan);
		await reloadGeoServices();
		console.log(`Applied. Restore with node scripts/macos-native-repair.mjs restore ${directory}`);
	} catch (error) {
		await restore(directory, plan);
		throw error;
	}
}

export async function main(argv) {
	if (process.platform !== "darwin" || process.getuid() === 0) throw new Error("Run as the logged-in Mac user");
	const [command, operand] = argv;
	if (!operand || argv.length !== 2) throw new Error("Usage: prepare <arguments.json> | apply <state-directory> | restore <state-directory> | status <state-directory>");
	if (command === "prepare") return prepare(operand);
	const plan = loadPlan(operand);
	if (command === "apply") return apply(operand, plan);
	if (command === "restore") return restore(operand, plan);
	if (command !== "status") throw new Error("Unknown native repair command");
	console.log(JSON.stringify({ state: plan.state, arguments: plan.args, files: plan.files.map(item => ({ name: item.name, currentMatchesCandidate: digest(fs.readFileSync(item.file)) === item.candidateSHA256, currentMatchesOriginal: digest(fs.readFileSync(item.file)) === item.originalSHA256 })) }, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
	main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
}
