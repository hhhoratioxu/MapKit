// Copyright 2026 hhhoratioxu. SPDX-License-Identifier: Apache-2.0
#include <fcntl.h>
#include <launch.h>
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>

int main(int argc, char *argv[]) {
	if (argc != 3 || getuid() == 0 || argv[1][0] != '/' || argv[2][0] != '/') return 64;
	int *sockets = NULL;
	size_t count = 0;
	int status = launch_activate_socket("MapKitRefresh", &sockets, &count);
	if (status != 0 || count != 1) {
		fprintf(stderr, "MapKit socket activation failed (%d, %zu sockets)\n", status, count);
		free(sockets);
		return 70;
	}
	int descriptor = sockets[0];
	free(sockets);
	int flags = fcntl(descriptor, F_GETFD);
	if (flags < 0 || fcntl(descriptor, F_SETFD, flags & ~FD_CLOEXEC) < 0) return 70;
	char descriptor_text[24];
	snprintf(descriptor_text, sizeof(descriptor_text), "%d", descriptor);
	char *arguments[] = {argv[1], argv[2], descriptor_text, NULL};
	execv(argv[1], arguments);
	perror("MapKit Node.js");
	return 70;
}
