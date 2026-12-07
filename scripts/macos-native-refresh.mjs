// Copyright 2026 hhhoratioxu. SPDX-License-Identifier: Apache-2.0
import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { TileSetStyle } from "@nsringo/mapkit";
import {
	atomicReplace, digest, keepNativeTileSources, nativeCachePaths, originURL, prepareNativeDefaults, prepareNativeManifest,
	readEnvelope, reloadNativeMaps, replacePayload, resolveArguments, restoreNativeDefaults, validateResources,
} from "./macos-native-cache.mjs";

const label = "io.github.hhhoratioxu.mapkit.native-refresh";
const retryDelay = 60_000;
const maximumCacheBytes = 8 * 1024 * 1024;
const cachePayload = envelope => Buffer.from(readEnvelope(envelope).find(field => field.number === 1).value);
export const nativeRefreshDirectory = path.join(os.homedir(), "Library/Application Support/MapKit/native-refresh");

function readIfPresent(file) {
	try {
		return fs.readFileSync(file);
	} catch (error) {
		if (error.code !== "ENOENT") throw error;
		return null;
	}
}

function readCache(file) {
	const stat = fs.lstatSync(file, { throwIfNoEntry: false });
	if (!stat) return null;
	if (!stat.isFile() || stat.uid !== process.getuid() || stat.size > maximumCacheBytes) {
		throw new Error("Unexpected native cache owner, file type or size");
	}
	return readIfPresent(file);
}

function writePrivate(file, contents) {
	const temporary = file + "." + randomUUID();
	try {
		fs.writeFileSync(temporary, contents, { mode: 0o600, flag: "wx" });
		fs.renameSync(temporary, file);
	} finally {
		if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
	}
}

function readState(file) {
	const saved = readIfPresent(file);
	return saved ? JSON.parse(saved) : {};
}

function saveState(file, state) {
	writePrivate(file, JSON.stringify(state, null, 2) + "\n");
}

function hasSatellite3D(resources, flyover) {
	return resources.tileGroup.some(group => {
		const styles = new Set(group.tileSet.map(ref => resources.tileSet[ref.tileSetIndex].style));
		return styles.has(TileSetStyle.SPUTNIK_C3M)
			&& styles.has(TileSetStyle.SPUTNIK_DSM)
			&& (!flyover || styles.has(TileSetStyle.FLYOVER_C3M_MESH) || styles.has(TileSetStyle.FLYOVER_V2_R3D));
	});
}

async function finishReload(stateFile, state, reload, now) {
	if (!state.pendingReload) return;
	if (state.reloadRetryAt > now()) return;
	saveState(stateFile, { ...state, reloadRetryAt: now() + retryDelay });
	const previousProcesses = await reload();
	const { lastError, reloadRetryAt, ...active } = state;
	saveState(stateFile, { ...active, pendingReload: false, ...previousProcesses });
}

export async function reconcileNativeCaches({
	files, stateFile, args, responseSource, createManifest = prepareNativeManifest, reload = reloadNativeMaps, now = Date.now,
}) {
	const originalManifest = readCache(files.manifest);
	const originalDefaults = readCache(files.defaults);
	if (!originalManifest || !originalDefaults) return "waiting-for-native-cache";
	if (originURL(originalManifest).searchParams.get("country_code") !== "CN") return "different-native-region";

	const state = readState(stateFile);
	const payload = cachePayload(originalManifest);
	const baseHash = digest(payload);
	const defaultsHash = digest(originalDefaults);
	if (state.ready?.nativeSources === true && state.ready.payloadHash === baseHash && state.ready.defaultsHash === defaultsHash) {
		await finishReload(stateFile, state, reload, now);
		return "ready";
	}
	const resources = validateResources(payload);
	const keepFlyover = args.Flyover === "XX";
	const has3D = hasSatellite3D(resources, keepFlyover);
	const priorManifest = state.backup?.manifest;
	const ownedManifest = has3D && priorManifest?.patchedPayloadHash === baseHash;
	const sourceManifest = ownedManifest ? Buffer.from(priorManifest.original, "base64") : originalManifest;
	let candidateManifest = ownedManifest ? keepNativeTileSources(sourceManifest, originalManifest, args) : originalManifest;
	const { candidateDefaults, originalFlag } = prepareNativeDefaults(originalDefaults);
	const needsDefaults = !originalDefaults.equals(candidateDefaults);
	if (has3D && candidateManifest.equals(originalManifest) && !needsDefaults) {
		const ready = { ...state, ready: { payloadHash: baseHash, defaultsHash, nativeSources: true } };
		saveState(stateFile, ready);
		await finishReload(stateFile, ready, reload, now);
		return "ready";
	}
	if (state.attempt?.baseHash === baseHash && now() < state.attempt.retryAt) return "waiting-to-retry";

	const attempt = { baseHash, retryAt: now() + retryDelay };
	saveState(stateFile, { ...state, attempt });
	if (!has3D) candidateManifest = await createManifest(originalManifest, args, responseSource);
	const manifestChanged = !candidateManifest.equals(originalManifest);
	const candidatePayload = cachePayload(candidateManifest);
	const candidateResources = manifestChanged ? validateResources(candidatePayload) : resources;
	if (!hasSatellite3D(candidateResources, keepFlyover)) throw new Error("Apple's response lacks usable satellite 3D layers");

	const changes = [];
	const backup = { ...state.backup };
	if (manifestChanged) {
		changes.push({ file: files.manifest, original: originalManifest, candidate: candidateManifest });
		backup.manifest = { original: sourceManifest.toString("base64"), patchedPayloadHash: digest(candidatePayload) };
	}
	if (needsDefaults) {
		changes.push({ file: files.defaults, original: originalDefaults, candidate: candidateDefaults });
		backup.defaults = { originalFlag };
	}

	// The OS may write either file while the supplemental manifest is downloading.
	if (!readCache(files.manifest)?.equals(originalManifest) || !readCache(files.defaults)?.equals(originalDefaults)) {
		saveState(stateFile, state);
		return "native-cache-changed";
	}
	const pending = { ...state, attempt, backup, pendingReload: true };
	saveState(stateFile, pending);
	const written = [];
	try {
		for (const change of changes) {
			atomicReplace(change.file, change.original, change.candidate);
			written.push(change);
		}
	} catch (error) {
		for (const change of written.reverse()) {
			if (readCache(change.file)?.equals(change.candidate)) atomicReplace(change.file, change.candidate, change.original);
		}
		saveState(stateFile, { ...state, attempt });
		throw error;
	}
	const applied = {
		...pending,
		ready: { payloadHash: digest(candidatePayload), defaultsHash: digest(candidateDefaults), nativeSources: true },
		refreshCount: (state.refreshCount ?? 0) + 1,
		lastRepair: {
			date: new Date(now()).toISOString(),
			nativeTileSets: resources.tileSet.length,
			repairedTileSets: candidateResources.tileSet.length,
			manifestChanged,
		},
	};
	saveState(stateFile, applied);
	await finishReload(stateFile, applied, reload, now);
	return "repaired";
}

export function restoreManagedCaches(files, state) {
	let changed = false;
	const manifest = readCache(files.manifest);
	if (manifest && state.backup?.manifest && digest(cachePayload(manifest)) === state.backup.manifest.patchedPayloadHash) {
		const original = Buffer.from(state.backup.manifest.original, "base64");
		atomicReplace(files.manifest, manifest, replacePayload(manifest, cachePayload(original)));
		changed = true;
	}
	const defaults = readCache(files.defaults);
	if (defaults && state.backup?.defaults) {
		const restored = restoreNativeDefaults(defaults, state.backup.defaults.originalFlag);
		if (!restored.equals(defaults)) {
			atomicReplace(files.defaults, defaults, restored);
			changed = true;
		}
	}
	return changed;
}

export async function runNativeRefresh(responseSource) {
	const stateFile = path.join(nativeRefreshDirectory, "state.json");
	const args = resolveArguments(JSON.parse(fs.readFileSync(path.join(nativeRefreshDirectory, "arguments.json"))));
	try {
		return await reconcileNativeCaches({ files: nativeCachePaths(), stateFile, args, responseSource });
	} catch (error) {
		saveState(stateFile, { ...readState(stateFile), lastError: { date: new Date().toISOString(), message: error.message } });
		throw error;
	}
}

function launchAgentPlist(program, files) {
	const escape = value => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
	const strings = values => values.map(value => "<string>" + escape(value) + "</string>").join("");
	return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
	<key>Label</key><string>${label}</string>
	<key>ProgramArguments</key><array>${strings([process.execPath, program, "run"])}</array>
	<key>RunAtLoad</key><true/>
	<key>WatchPaths</key><array>${strings(Object.values(files))}</array>
	<key>StartInterval</key><integer>60</integer>
</dict></plist>
`;
}

function launchctl(args) {
	return execFileSync("/bin/launchctl", args, { stdio: ["ignore", "pipe", "pipe"], timeout: 10_000, encoding: "utf8" });
}

export async function main(argv, responseSource) {
	if (process.platform !== "darwin" || process.getuid() === 0) throw new Error("Run as the logged-in Mac user");
	const [command, operand] = argv;
	const directory = nativeRefreshDirectory;
	const plist = path.join(os.homedir(), "Library/LaunchAgents", label + ".plist");
	const stateFile = path.join(directory, "state.json");
	const argumentsFile = path.join(directory, "arguments.json");
	const program = path.join(directory, "mapkit-macos-refresh.mjs");
	const domain = "gui/" + process.getuid();
	const service = domain + "/" + label;
	const files = nativeCachePaths();
	const registered = () => spawnSync("/bin/launchctl", ["print", service], { stdio: "ignore" }).status === 0;

	if (command === "run" && argv.length === 1) {
		await runNativeRefresh(responseSource);
		return;
	}
	if (command === "install" && argv.length === 2) {
		const args = resolveArguments(JSON.parse(fs.readFileSync(operand)));
		if (args.Satellite3D !== "XX") throw new Error("The existing settings must select overseas satellite 3D (Satellite3D=XX)");
		const ownProgram = fs.readFileSync(process.argv[1]);
		const agentPlist = launchAgentPlist(program, files);
		execFileSync("/usr/bin/plutil", ["-lint", "-"], { input: agentPlist, stdio: ["pipe", "pipe", "pipe"] });
		fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
		fs.mkdirSync(path.dirname(plist), { recursive: true, mode: 0o700 });
		const contents = [[program, ownProgram], [argumentsFile, JSON.stringify(args, null, 2) + "\n"], [plist, agentPlist]];
		const previous = contents.map(([file]) => [file, readIfPresent(file)]);
		const wasRegistered = registered();
		if (wasRegistered) launchctl(["bootout", service]);
		try {
			for (const [file, bytes] of contents) writePrivate(file, bytes);
			launchctl(["bootstrap", domain, plist]);
		} catch (error) {
			for (const [file, bytes] of previous) {
				if (bytes !== null) writePrivate(file, bytes);
				else if (fs.existsSync(file)) fs.unlinkSync(file);
			}
			if (wasRegistered) launchctl(["bootstrap", domain, plist]);
			throw error;
		}
		console.log("Installed " + label);
		return;
	}
	if (command === "status" && argv.length === 1) {
		const { refreshCount, lastRepair, lastError, pendingReload, previousGeoServicesPID, previousMapsPID } = readState(stateFile);
		console.log(JSON.stringify({ registered: registered(), refreshCount, lastRepair, lastError, pendingReload, previousGeoServicesPID, previousMapsPID }, null, 2));
		return;
	}
	if (command === "uninstall" && argv.length === 1) {
		if (registered()) launchctl(["bootout", service]);
		if (fs.existsSync(plist)) fs.unlinkSync(plist);
		if (restoreManagedCaches(files, readState(stateFile))) await reloadNativeMaps();
		for (const file of [stateFile, argumentsFile, program]) if (fs.existsSync(file)) fs.unlinkSync(file);
		console.log("Removed " + label);
		return;
	}
	throw new Error("Usage: node mapkit-macos-refresh.mjs install <arguments.json> | status | uninstall");
}
