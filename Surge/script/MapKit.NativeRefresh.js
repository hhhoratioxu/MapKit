// Copyright 2026 hhhoratioxu. SPDX-License-Identifier: Apache-2.0
(function wakeMapKit() {
	let controller;
	try {
		controller = JSON.parse($persistentStore.read("MapKitNativeRefreshV1"));
	} catch {
		console.log("MapKit 本机辅助程序尚未绑定。");
		$done({});
		return;
	}
	if (!controller || !Number.isInteger(controller.port) || controller.port < 1 || controller.port > 65535 ||
		typeof controller.token !== "string" || !/^[a-f0-9]{64}$/.test(controller.token)) {
		console.log("请先安装并绑定 MapKit 本机辅助程序。");
		$done({});
		return;
	}
	$httpClient.post({
		url: "http://127.0.0.1:" + controller.port + "/refresh",
		headers: { "X-MapKit-Refresh": controller.token },
		policy: "DIRECT",
		timeout: 5,
		"auto-redirect": false,
		"auto-cookie": false,
	}, function (error, response) {
		if (error || !response || response.status !== 204) console.log("MapKit 本机辅助程序暂不可用。");
		else console.log("MapKit 已唤起本机辅助程序。");
		$done({});
	});
})();
