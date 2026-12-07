// Copyright 2026 hhhoratioxu. SPDX-License-Identifier: Apache-2.0
import { spawnSync } from "node:child_process";
import { timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { nativeCachePaths } from "./macos-native-cache.mjs";
import { runNativeRefresh } from "./macos-native-refresh.mjs";

const leaseDuration = 7 * 60_000;
export const surgeModuleName = "MapKit 原生地图";
const subscriptionName = "MapKit 原生地图（订阅）";
export const surgeServiceLabel = "io.github.hhhoratioxu.mapkit.surge-native";
export const surgeCLI = "/Applications/Surge.app/Contents/Applications/surge-cli";
export const surgeRefreshDirectory = path.join(os.homedir(), "Library/Application Support/MapKit/surge-native");

export function serveSurgeRefresh(fd, responseSource) {
	if (process.platform !== "darwin" || process.getuid() === 0 || !Number.isSafeInteger(fd) || fd < 0) {
		throw new Error("Expected a current-user launchd socket");
	}
	const control = JSON.parse(fs.readFileSync(path.join(surgeRefreshDirectory, "control.json")));
	if (!/^[a-f0-9]{64}$/.test(control.token)) throw new Error("Invalid MapKit controller key");
	const token = Buffer.from(control.token);
	const statusFile = path.join(surgeRefreshDirectory, "status.json");
	const legacyJob = `gui/${process.getuid()}/io.github.hhhoratioxu.mapkit.native-refresh`;
	const paths = Object.values(nativeCachePaths());
	const names = new Set(paths.map(value => path.basename(value)));
	let watcher, fallback, debounce, expiry, running;
	let stopped = false;

	function saveResult(result) {
		const value = { result, time: new Date().toISOString(), pid: process.pid, runtime: process.version };
		fs.writeFileSync(statusFile + ".tmp", JSON.stringify(value) + "\n", { mode: 0o600 });
		fs.renameSync(statusFile + ".tmp", statusFile);
	}

	async function check() {
		if (stopped || running) return;
		const modules = spawnSync(surgeCLI, ["module", "list"], { encoding: "utf8", timeout: 3000 });
		const enabled = modules.stdout?.split("\n").map(line => line.trim());
		if (!enabled?.some(line => line === "[on] " + surgeModuleName || line === "[on] " + subscriptionName)) {
			stop();
			return;
		}
		if (spawnSync("/bin/launchctl", ["print", legacyJob], { stdio: "ignore", timeout: 3000 }).status === 0) {
			saveResult("legacy-task-active");
			return;
		}
		running = runNativeRefresh(responseSource);
		try {
			saveResult(await running);
		} catch (error) {
			saveResult(error.message);
		} finally {
			running = undefined;
		}
	}

	function activate() {
		if (stopped) return;
		clearTimeout(expiry);
		expiry = setTimeout(stop, leaseDuration);
		if (!watcher && fs.existsSync(path.dirname(paths[0]))) {
			watcher = fs.watch(path.dirname(paths[0]), (_, name) => {
				if (name && !names.has(name)) return;
				clearTimeout(debounce);
				debounce = setTimeout(check, 400);
			});
			watcher.on("error", () => { watcher?.close(); watcher = undefined; });
		}
		fallback ??= setInterval(check, 60_000);
		void check();
	}

	const server = http.createServer({ maxHeaderSize: 4096, headersTimeout: 3000, requestTimeout: 6000 }, (req, res) => {
		const credential = req.headers["x-mapkit-refresh"];
		const key = typeof credential === "string" ? Buffer.from(credential) : Buffer.alloc(0);
		const validRequest = req.socket.remoteAddress === "127.0.0.1" &&
			req.method === "POST" && req.url === "/refresh" && !req.headers["transfer-encoding"] &&
			(req.headers["content-length"] === undefined || req.headers["content-length"] === "0") &&
			key.length === token.length && timingSafeEqual(key, token);
		res.setHeader("Connection", "close");
		res.writeHead(validRequest ? 204 : 404).end();
		if (validRequest) setImmediate(activate);
	});
	server.keepAliveTimeout = 1000;
	server.maxConnections = 8;
	server.setTimeout(5000, socket => socket.destroy());
	server.listen({ fd });

	function stop() {
		stopped = true;
		clearTimeout(expiry);
		clearTimeout(debounce);
		clearInterval(fallback);
		watcher?.close();
		server.close();
		server.closeAllConnections();
	}
	expiry = setTimeout(stop, 5000);
	process.once("SIGTERM", stop);
}
