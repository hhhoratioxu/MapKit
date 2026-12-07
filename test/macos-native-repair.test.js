import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { BinaryWriter, WireType } from "@protobuf-ts/runtime";
import { Resources, TileSetStyle } from "@nsringo/mapkit";
import { atomicReplace, compose, readEnvelope, replacePayload, resolveArguments, restoreCacheFiles, validateResources } from "../scripts/macos-native-repair.mjs";
import { reconcileNativeCaches, restoreManagedCaches } from "../scripts/macos-native-refresh.mjs";
import { digest, keepNativeTileSources } from "../scripts/macos-native-cache.mjs";

const argumentsObject = {
	CountryCode: "US", Environment: "AUTO", Dispatcher: "AutoNavi", Directions: "AutoNavi", RAP: "Apple", LocationShift: "AUTO",
	Map: "CN", Satellite2D: "CN", Satellite3D: "XX", Traffic: "CN", POI: "CN", Flyover: "XX", Munin: "XX", Road: "CN", Earth: "CN", Transit: "CN",
};

test("native preparation preserves every explicit existing argument and rejects silent fallback", () => {
	assert.deepEqual(resolveArguments(argumentsObject), argumentsObject);
	assert.deepEqual(resolveArguments({ arguments: argumentsObject }), argumentsObject);
	assert.throws(() => resolveArguments({ ...argumentsObject, Satellite2D: "unsupported" }), /Satellite2D/);
	const incomplete = { ...argumentsObject };
	delete incomplete.Dispatcher;
	assert.throws(() => resolveArguments(incomplete), /Dispatcher/);
});

test("native composition retains the selected CN satellite source across different query orders", async () => {
	const targetURL = new URL("https://gspe35-ssl.ls.apple.com/geo_manifest/dynamic/config?application=geod&country_code=US&os=osx");
	const sourceURL = new URL("https://gspe35-ssl.ls.apple.com/geo_manifest/dynamic/config?os=osx&country_code=CN&application=geod");
	const target = Resources.toBinary(Resources.create({
		tileSet: [
			{ style: TileSetStyle.RASTER_SATELLITE, validVersion: [{ identifier: 777 }] },
			{ style: TileSetStyle.SPUTNIK_C3M, validVersion: [{ identifier: 1 }] },
		],
		tileGroup: [{ identifier: 1, tileSet: [{ tileSetIndex: 0, identifier: 777 }, { tileSetIndex: 1, identifier: 1 }] }],
	}));
	const source = Resources.toBinary(Resources.create({
		tileSet: [{ style: TileSetStyle.RASTER_SATELLITE, validVersion: [{ identifier: 68 }] }],
		tileGroup: [{ identifier: 1, tileSet: [{ tileSetIndex: 0, identifier: 68 }] }],
	}));
	const body = await compose(targetURL, target, sourceURL, source, argumentsObject);
	const result = validateResources(body);
	assert.equal(result.tileSet.find(tile => tile.style === TileSetStyle.RASTER_SATELLITE).validVersion[0].identifier, 68);
	assert.ok(result.tileSet.some(tile => tile.style === TileSetStyle.SPUTNIK_C3M));
});

for (const country of ["US", "CN"]) {
	test(`native composition with a full macOS version profile preserves CN imagery and global 3D when targeting ${country}`, async () => {
		const usURL = new URL("https://gspe35-ssl.ls.apple.com/geo_manifest/dynamic/config?application=geod&application_version=1&country_code=US&hardware=MacBookPro18%2C1&os=osx&os_build=26C5035r&os_version=27.3");
		const cnURL = new URL("https://gspe35-ssl.ls.apple.com/geo_manifest/dynamic/config?os_version=27.3&os_build=26C5035r&os=osx&hardware=MacBookPro18%2C1&country_code=CN&application_version=1&application=geod");
		const us = Resources.toBinary(Resources.create({
			tileSet: [
				{ style: TileSetStyle.RASTER_SATELLITE, validVersion: [{ identifier: 777 }] },
				{ style: TileSetStyle.SPUTNIK_C3M, validVersion: [{ identifier: 1 }] },
			],
			tileGroup: [{ identifier: 1, tileSet: [{ tileSetIndex: 0, identifier: 777 }, { tileSetIndex: 1, identifier: 1 }] }],
		}));
		const cn = Resources.toBinary(Resources.create({
			tileSet: [{ style: TileSetStyle.RASTER_SATELLITE, validVersion: [{ identifier: 68 }] }],
			tileGroup: [{ identifier: 1, tileSet: [{ tileSetIndex: 0, identifier: 68 }] }],
		}));
		const internationalTarget = country === "US";
		const result = validateResources(await compose(
			internationalTarget ? usURL : cnURL, internationalTarget ? us : cn,
			internationalTarget ? cnURL : usURL, internationalTarget ? cn : us,
			{ ...argumentsObject, CountryCode: country },
		));
		assert.equal(result.tileSet.find(tile => tile.style === TileSetStyle.RASTER_SATELLITE).validVersion[0].identifier, 68);
		assert.equal(result.tileSet.find(tile => tile.style === TileSetStyle.SPUTNIK_C3M)?.validVersion[0].identifier, 1);
	});
}

test("native payload replacement preserves origin, regional metadata and unknown envelope fields", () => {
	const original = new BinaryWriter()
		.tag(1, WireType.LengthDelimited).bytes(Uint8Array.of(8, 1))
		.tag(3, WireType.LengthDelimited).bytes(Uint8Array.of(12, 34, 56))
		.tag(2, WireType.LengthDelimited).string('"https://gspe35-ssl.ls.apple.com/geo_manifest/dynamic/config?country_code=CN"')
		.tag(90, WireType.Varint).uint32(400)
		.finish();
	const replacement = Uint8Array.of(8, 2, 16, 0);
	const result = readEnvelope(replacePayload(original, replacement));
	const before = readEnvelope(original);
	assert.deepEqual(Buffer.from(result[0].value), Buffer.from(replacement));
	assert.deepEqual(result.slice(1).map(field => Buffer.from(field.wireBytes)), before.slice(1).map(field => Buffer.from(field.wireBytes)));
});

test("ambiguous or wrongly encoded native resource envelopes are rejected", () => {
	assert.throws(() => readEnvelope(new Uint8Array()), /Ambiguous/);
	const duplicate = new BinaryWriter().tag(1, 2).bytes(Uint8Array.of(8, 1)).tag(1, 2).bytes(Uint8Array.of(8, 2)).finish();
	assert.throws(() => readEnvelope(duplicate), /Ambiguous/);
	const wrongWire = new BinaryWriter().tag(1, 0).uint32(1).finish();
	assert.throws(() => readEnvelope(wrongWire), /Unsupported/);
});

test("native layer validation checks selected versions including zero and rejects broken references", () => {
	const manifest = Resources.create({
		tileSet: [{ style: TileSetStyle.SPUTNIK_DSM_GLOBAL, validVersion: [{ identifier: 0 }] }],
		tileGroup: [{ identifier: 1, tileSet: [{ tileSetIndex: 0, identifier: 0 }] }],
	});
	assert.equal(validateResources(Resources.toBinary(manifest)).tileSet.length, 1);
	manifest.tileGroup[0].tileSet[0].identifier = 1;
	assert.throws(() => validateResources(Resources.toBinary(manifest)), /Invalid tile group reference/);
	manifest.tileGroup[0].tileSet[0].identifier = 0;
	manifest.tileGroup[0].resourceIndex = [12];
	assert.throws(() => validateResources(Resources.toBinary(manifest)), /Invalid resource reference/);
});

test("native cache writes keep file permissions and refuse a changed source", () => {
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), "mapkit-native-atomic-"));
	try {
		const file = path.join(directory, "cache");
		fs.writeFileSync(file, "original", { mode: 0o640 });
		assert.throws(() => atomicReplace(file, Buffer.from("stale"), Buffer.from("candidate")), /changed before/);
		assert.equal(fs.readFileSync(file, "utf8"), "original");
		atomicReplace(file, Buffer.from("original"), Buffer.from("candidate"));
		assert.equal(fs.readFileSync(file, "utf8"), "candidate");
		assert.equal(fs.statSync(file).mode & 0o777, 0o640);
		assert.deepEqual(fs.readdirSync(directory), ["cache"]);
	} finally {
		fs.rmSync(directory, { recursive: true, force: true });
	}
});

test("native rollback restores the pair and preserves independently updated manifest metadata", () => {
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), "mapkit-native-restore-"));
	try {
		const original = Buffer.from(new BinaryWriter().tag(1, 2).bytes(Uint8Array.of(8, 1)).tag(2, 2).string("original metadata").finish());
		const candidate = replacePayload(original, Uint8Array.of(8, 2));
		const independentMetadata = Buffer.from(new BinaryWriter().tag(99, WireType.Varint).uint32(7).finish());
		const files = ["manifest", "defaults"].map(name => ({ name, file: path.join(directory, `${name}.live`) }));
		fs.writeFileSync(path.join(directory, "manifest.original"), original);
		fs.writeFileSync(path.join(directory, "manifest.candidate"), candidate);
		fs.writeFileSync(files[0].file, Buffer.concat([candidate, independentMetadata]));
		fs.writeFileSync(path.join(directory, "defaults.original"), "old defaults");
		fs.writeFileSync(path.join(directory, "defaults.candidate"), "new defaults");
		fs.writeFileSync(files[1].file, "new defaults");
		restoreCacheFiles(directory, { files });
		assert.deepEqual(fs.readFileSync(files[0].file), Buffer.concat([original, independentMetadata]));
		assert.equal(fs.readFileSync(files[1].file, "utf8"), "old defaults");
		const newerNative = replacePayload(original, Uint8Array.of(8, 3));
		fs.writeFileSync(files[0].file, newerNative);
		restoreCacheFiles(directory, { files });
		assert.deepEqual(fs.readFileSync(files[0].file), newerNative);
	} finally {
		fs.rmSync(directory, { recursive: true, force: true });
	}
});

test("native flag rollback preserves the original plist value type and independent changes", { skip: process.platform !== "darwin" }, () => {
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), "mapkit-native-plist-"));
	try {
		const key = "com\\.apple\\.GEO.CountryProviders.CN.ShouldEnableLagunaBeach";
		const plist = (args, input) => execFileSync("/usr/bin/plutil", [...args, "-o", "-", "-"], { input, stdio: ["pipe", "pipe", "pipe"] });
		const xml = '<plist version="1.0"><dict><key>com.apple.GEO</key><dict><key>CountryProviders</key><dict><key>CN</key><dict><key>ShouldEnableLagunaBeach</key><integer>1</integer></dict></dict></dict></dict></plist>';
		const original = plist(["-convert", "binary1"], xml);
		const originalFlag = plist(["-extract", key, "xml1"], original).toString();
		const candidate = plist(["-replace", key, "-bool", "YES"], original);
		const external = plist(["-insert", "IndependentUpdate", "-integer", "42"], candidate);
		const file = path.join(directory, "defaults.live");
		fs.writeFileSync(path.join(directory, "defaults.original"), original);
		fs.writeFileSync(path.join(directory, "defaults.candidate"), candidate);
		fs.writeFileSync(file, external);
		restoreCacheFiles(directory, { files: [{ name: "defaults", file }], originalFlag });
		const restored = fs.readFileSync(file);
		assert.equal(plist(["-extract", key, "raw"], restored).toString().trim(), "1");
		assert.equal(plist(["-extract", "IndependentUpdate", "raw"], restored).toString().trim(), "42");
	} finally {
		fs.rmSync(directory, { recursive: true, force: true });
	}
});

const refreshedDefaults = '<plist version="1.0"><dict><key>com.apple.GEO</key><dict><key>CountryProviders</key><dict><key>CN</key><dict><key>ShouldEnableLagunaBeach</key><false/></dict></dict></dict></dict></plist>';
const nativeOrigin = "https://gspe35-ssl.ls.apple.com/geo_manifest/dynamic/config?os=osx&country_code=CN";

function refreshManifest(version, include3D = false, extraStyles = []) {
	const styles = ["RASTER_SATELLITE", ...extraStyles];
	if (include3D) styles.push("SPUTNIK_C3M", "SPUTNIK_DSM", "FLYOVER_C3M_MESH");
	const body = Resources.toBinary(Resources.create({
		tileSet: styles.map(style => ({ style: TileSetStyle[style], validVersion: [{ identifier: version }] })),
		tileGroup: [{ identifier: 1, tileSet: styles.map((_, tileSetIndex) => ({ tileSetIndex, identifier: version })) }],
	}));
	return Buffer.from(new BinaryWriter().tag(1, 2).bytes(body).tag(2, 2).string(nativeOrigin).finish());
}

async function withRefreshCache(check) {
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), "mapkit-native-refresh-"));
	const files = { manifest: path.join(directory, "manifest"), defaults: path.join(directory, "defaults") };
	const stateFile = path.join(directory, "state.json");
	try {
		fs.writeFileSync(files.manifest, refreshManifest(68));
		fs.writeFileSync(files.defaults, refreshedDefaults);
		await check({ files, stateFile, args: argumentsObject });
	} finally {
		fs.rmSync(directory, { recursive: true, force: true });
	}
}

test("automatic refresh uses the current native generation and skips metadata-only changes", { skip: process.platform !== "darwin" }, async () => {
	await withRefreshCache(async options => {
		let downloads = 0, reloads = 0;
		const reconcile = () => reconcileNativeCaches({
			...options,
			createManifest: async original => {
				downloads++;
				const resources = validateResources(readEnvelope(original)[0].value);
				return refreshManifest(resources.tileSet[0].validVersion[0].identifier, true);
			},
			reload: () => { reloads++; return { previousMapsPID: 12, previousGeoServicesPID: 8 }; },
		});
		assert.equal(await reconcile(), "repaired");
		const independentMetadata = Buffer.from(new BinaryWriter().tag(99, WireType.Varint).uint32(7).finish());
		fs.appendFileSync(options.files.manifest, independentMetadata);
		assert.equal(await reconcile(), "ready");
		assert.equal(downloads, 1);
		assert.equal(reloads, 1);
		fs.writeFileSync(options.files.manifest, refreshManifest(69));
		assert.equal(await reconcile(), "repaired");
		assert.deepEqual(fs.readFileSync(options.files.manifest), refreshManifest(69, true));
		const state = JSON.parse(fs.readFileSync(options.stateFile));
		assert.equal(state.refreshCount, 2);
		assert.equal(state.previousMapsPID, 12);
		assert.equal(state.pendingReload, false);
		assert.equal(restoreManagedCaches(options.files, state), true);
		assert.deepEqual(fs.readFileSync(options.files.manifest), refreshManifest(69));
	});
});

test("automatic refresh preserves a newer Apple cache and retries after a failed request", { skip: process.platform !== "darwin" }, async () => {
	await withRefreshCache(async options => {
		let time = 1_000;
		const settings = { ...options, reload: () => assert.fail("No reload before a successful repair"), now: () => time };
		const incoming = refreshManifest(69);
		assert.equal(await reconcileNativeCaches({
			...settings,
			createManifest: async () => {
				fs.writeFileSync(options.files.manifest, incoming);
				return refreshManifest(68, true);
			},
		}), "native-cache-changed");
		assert.deepEqual(fs.readFileSync(options.files.manifest), incoming);
		assert.equal(fs.readFileSync(options.files.defaults, "utf8"), refreshedDefaults);
		const offline = () => reconcileNativeCaches({
			...settings, createManifest: async () => { throw new Error("network unavailable"); },
		});
		await assert.rejects(offline, /network unavailable/);
		assert.equal(await offline(), "waiting-to-retry");
		time += 60_000;
		await assert.rejects(offline, /network unavailable/);
		assert.deepEqual(fs.readFileSync(options.files.manifest), incoming);
	});
});

test("an interrupted Maps reload is retried without rewriting or downloading the manifest again", { skip: process.platform !== "darwin" }, async () => {
	await withRefreshCache(async options => {
		let time = 1_000;
		const settings = { ...options, now: () => time };
		await assert.rejects(reconcileNativeCaches({
			...settings, createManifest: async () => refreshManifest(68, true),
			reload: () => { throw new Error("Maps still closing"); },
		}), /Maps still closing/);
		time += 60_000;
		let reloaded = false;
		assert.equal(await reconcileNativeCaches({
			...settings,
			createManifest: async () => assert.fail("The manifest is already repaired"),
			reload: () => { reloaded = true; return { previousMapsPID: 12 }; },
		}), "ready");
		assert.equal(reloaded, true);
		assert.deepEqual(fs.readFileSync(options.files.manifest), refreshManifest(68, true));
	});
});

test("China-selected families keep original tile styles when upgrading an existing repair", { skip: process.platform !== "darwin" }, async () => {
	await withRefreshCache(async options => {
		const stock = refreshManifest(68, false, ["VECTOR_POI"]);
		const oldCandidate = refreshManifest(68, true, ["VECTOR_POI", "POI_BUSYNESS", "SPR_ASSET_METADATA"]);
		const readStyles = manifest => validateResources(readEnvelope(manifest)[0].value).tileSet.map(tile => TileSetStyle[tile.style]);
		const expected = readStyles(refreshManifest(68, true, ["VECTOR_POI"]));
		const keepInternational = keepNativeTileSources(stock, oldCandidate, { ...argumentsObject, POI: "XX" });
		assert.ok(readStyles(keepInternational).includes("POI_BUSYNESS"));
		assert.ok(!readStyles(keepInternational).includes("SPR_ASSET_METADATA"));
		fs.writeFileSync(options.files.manifest, oldCandidate);
		const hash = digest(readEnvelope(oldCandidate)[0].value);
		fs.writeFileSync(options.stateFile, JSON.stringify({
			ready: { payloadHash: hash, defaultsHash: digest(fs.readFileSync(options.files.defaults)) },
			backup: { manifest: { original: stock.toString("base64"), patchedPayloadHash: hash } },
		}));
		const result = await reconcileNativeCaches({
			...options,
			createManifest: async () => assert.fail("The existing repair already has the overseas layers"),
			reload: () => ({ previousMapsPID: 12 }),
		});
		assert.equal(result, "repaired");
		assert.deepEqual(readStyles(fs.readFileSync(options.files.manifest)), expected);
		const next = JSON.parse(fs.readFileSync(options.stateFile));
		assert.deepEqual(Buffer.from(next.backup.manifest.original, "base64"), stock);
		assert.equal(restoreManagedCaches(options.files, next), true);
		assert.deepEqual(fs.readFileSync(options.files.manifest), stock);
	});
});
